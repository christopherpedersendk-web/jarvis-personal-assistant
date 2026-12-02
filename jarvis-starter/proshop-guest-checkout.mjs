// Uses Commerce's existing orders, transaction journal, master data and stop.
import { createHash, randomUUID } from 'node:crypto';
import { masterDataFingerprint, shareProfile } from './master-data.mjs';
import { proshopBasket, proshopDetails, assertProshopBasket } from './proshop.mjs';
import { proshopGuestForm, proshopGuestPayload, guestContact } from './proshop-guest.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const origin = 'https://www.proshop.dk';

function closed(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('Ukendte gæstereviewfelter.');
  }
}

const itemsHash = row => hash([row.store, row.currency, row.paymentMethod, row.items]);

export class ProshopGuestCheckout {
  constructor(work) {
    this.work = work;
  }

  enabled() {
    const work = this.work;
    work.assert();
    if (!work.guestEnabled || !work.proshopSession) {
      throw new Error('Gæstekontakt er ikke aktiveret i dette miljø.');
    }
  }

  row(id) {
    const record = this.work.rows().find(item => item.id === id);
    if (
      !record ||
      record.status !== 'cart_verified' ||
      record.store !== 'proshop' ||
      record.currency !== 'DKK' ||
      record.paymentMethod !== 'manual' ||
      record.items.length !== 1 ||
      record.items[0].quantity !== 1 ||
      !String(record.items[0].url || '').startsWith(`${origin}/`)
    ) {
      throw new Error('Gæstereview kræver en verificeret Proshop-kurv med én vare i DKK.');
    }
    return record;
  }

  share(profileId, revision) {
    return shareProfile(this.work.masterData(), {
      profileId,
      expectedRevision: revision,
      origin,
      allowedOrigins: [origin],
    });
  }

  async inspect(session, row, signal) {
    const basket = proshopBasket((await session.basket({ signal })).html);
    assertProshopBasket(basket, row);
    const details = proshopDetails((await session.details({ signal })).html);
    assertProshopBasket(details, row);
    const checkout = await session.checkout({ signal });
    if (checkout.status !== 200) {
      throw new Error('Gæsteformularen kunne ikke læses. Ingen kontaktoplysninger er sendt.');
    }
    return {
      cartHash: hash(basket.lines),
      form: proshopGuestForm(checkout.html),
    };
  }

  check(row, review) {
    const work = this.work;
    this.enabled();
    work.control.assertAllowed(review.scope);
    if (
      row.status !== 'cart_verified' ||
      row.revision !== review.orderRevision ||
      review.expires <= work.now() ||
      itemsHash(row) !== review.itemsHash ||
      masterDataFingerprint(work.masterData()) !== review.profileFingerprint
    ) {
      throw new Error('Ordre, kontaktvalg eller gæstereview er ændret, stoppet eller udløbet.');
    }
    const { reviewHash, ...basis } = review;
    if (hash(basis) !== reviewHash) {
      throw new Error('Gæstereviewets grundlag er ændret.');
    }
  }

  async preview(id, input) {
    closed(input, ['expectedRevision', 'profileId', 'profileRevision', 'billingChoice']);
    this.enabled();
    const work = this.work;
    if (work.preparing) {
      throw new Error('En handelsoperation er allerede aktiv.');
    }
    if (input.billingChoice !== 'same-as-delivery') {
      throw new Error('Den observerede gæsteformular understøtter kun eksplicit samme leverings- og faktureringsadresse.');
    }
    work.preparing = true;
    try {
      const row = this.row(id);
      if (row.revision !== input.expectedRevision) {
        throw new Error('Ordren er ændret. Hent den aktuelle revision.');
      }
      const shared = this.share(input.profileId, input.profileRevision);
      const contact = guestContact(shared.profile);
      const scope = work.control.current();
      return await work.control.controlled(async signal => {
        const { cartHash, form } = await this.inspect(work.proshopSession(id), row, signal);
        work.control.assertAllowed(scope);
        const fields = proshopGuestPayload(form.token, contact);
        return work.transact(['commerceOrders'], async () => {
          const current = this.row(id);
          if (
            current.revision !== input.expectedRevision ||
            masterDataFingerprint(work.masterData()) !== shared.fingerprint
          ) {
            throw new Error('Ordre eller Stamdata ændredes under læsningen.');
          }
          work.control.assertAllowed(scope);
          current.revision++;
          const review = {
            id: randomUUID(),
            purpose: 'proshop-guest-contact',
            orderId: id,
            orderRevision: current.revision,
            profileId: input.profileId,
            profileRevision: shared.revision,
            profileFingerprint: shared.fingerprint,
            billingChoice: input.billingChoice,
            itemsHash: itemsHash(current),
            cartHash,
            contractHash: form.contractHash,
            scope,
            expires: work.now() + 120_000,
          };
          review.reviewHash = hash(review);
          current.guestReview = review;
          await work.save();
          return {
            order: structuredClone(current),
            review: structuredClone(review),
            contact: {
              name: fields.Name,
              street: fields.Address1,
              postalCode: fields.ZipCode,
              city: fields.City,
              country: fields.CountryCode,
              phone: fields.Phone,
              email: fields['AnonymousUser.Email'],
            },
            notice:
              'Gennemgå ordre og de valgte kontaktoplysninger privat. Godkendelse sender dem én gang til Proshops gæsteformular, hvor de kan gemmes i gæstesessionen. Fragt, levering og fuld checkout er endnu ikke bekræftet. Ingen konto-login, betaling eller bindende ordre sendes.',
          };
        });
      }, scope);
    } finally {
      work.preparing = false;
    }
  }

  async cancel(id, input) {
    closed(input, ['expectedRevision']);
    const work = this.work;
    return work.transact(['commerceOrders'], async () => {
      const row = this.row(id);
      if (row.revision !== input.expectedRevision) {
        throw new Error('Gæstereviewet er ændret.');
      }
      delete row.guestReview;
      row.revision++;
      await work.save();
      return {
        order: structuredClone(row),
        notice: 'Gæstereview annulleret. Ingen kontaktoplysninger er sendt, og kurven er uændret.',
      };
    });
  }

  async submit(id, input) {
    closed(input, ['expectedRevision', 'reviewId', 'reviewHash']);
    this.enabled();
    const work = this.work;
    if (work.preparing || work.rows().some(item => item.status === 'unknown')) {
      throw new Error('Handelsarbejde er aktivt eller har ukendt udfald. Inspicér journalen før nye writes.');
    }
    work.preparing = true;
    let consumed = false;
    let writeStarted = false;
    try {
      let row = this.row(id);
      const review = row.guestReview;
      if (
        !review ||
        row.revision !== input.expectedRevision ||
        review.id !== input.reviewId ||
        review.reviewHash !== input.reviewHash
      ) {
        throw new Error('Gæstereviewet mangler, er ændret eller allerede brugt.');
      }
      this.check(row, review);
      const shared = this.share(review.profileId, review.profileRevision);
      const contact = guestContact(shared.profile);
      const session = work.proshopSession(id);
      return await work.control.controlled(async signal => {
        const observed = await this.inspect(session, row, signal);
        this.check(this.row(id), review);
        if (observed.cartHash !== review.cartHash || observed.form.contractHash !== review.contractHash) {
          throw new Error('Kurv eller formular er ændret siden review. Intet er sendt.');
        }
        proshopGuestPayload(observed.form.token, contact);
        if (typeof session.guestContact !== 'function') {
          throw new Error('Den afgrænsede gæstetransport er ikke konfigureret.');
        }
        row = await work.transact(['commerceOrders'], async () => {
          const current = this.row(id);
          this.check(current, review);
          if (current.guestReview?.id !== review.id) {
            throw new Error('Gæstereviewet er erstattet.');
          }
          current.status = 'guest_sending';
          current.revision++;
          delete current.guestReview;
          current.profileId = review.profileId;
          current.profileRevision = review.profileRevision;
          current.profileFingerprint = review.profileFingerprint;
          current.billingChoice = review.billingChoice;
          current.guestContact = {
            status: 'sending',
            reviewId: review.id,
            at: new Date(work.now()).toISOString(),
          };
          await work.save();
          return structuredClone(current);
        });
        consumed = true;
        work.control.assertAllowed(review.scope);
        signal.throwIfAborted();
        writeStarted = true;
        const response = await session.guestContact({ token: observed.form.token, guest: contact, signal });
        work.control.assertAllowed(review.scope);
        signal.throwIfAborted();
        if (response.redirectOrigin && response.redirectOrigin !== origin) {
          throw new Error('Uventet gæste-redirect. Intet følges automatisk.');
        }
        return work.transact(['commerceOrders'], async () => {
          const current = work.rows().find(item => item.id === id);
          if (current.status !== 'guest_sending' || current.guestContact?.reviewId !== review.id) {
            throw new Error('Gæsteforløbet blev stoppet eller ændret.');
          }
          work.control.assertAllowed(review.scope);
          current.status = 'guest_contact_sent';
          current.guestContact = {
            ...current.guestContact,
            status: 'response_received',
            httpStatus: response.status,
            nextStep: 'unverified',
            handoffReady: false,
          };
          await work.save();
          return {
            order: structuredClone(current),
            notice:
              'Kontaktformularen blev sendt én gang, og butikken svarede. Accept af kontaktoplysninger, fragt, levering, betalingsformer og sessionovertagelse er endnu ikke verificeret. Ingen automatisk gentagelse, betaling eller bindende ordre. Delingslinket overfører fortsat kun varer, ikke gæstesessionen.',
          };
        });
      }, review.scope);
    } catch (error) {
      if (consumed) {
        await work.transact(['commerceOrders'], async () => {
          const current = work.rows().find(item => item.id === id);
          if (current) current.status = writeStarted ? 'unknown' : 'stopped';
          await work.save();
        }).catch(() => {});
      }
      throw new Error(
        consumed
          ? 'Gæstekontaktens udfald kræver manuel inspektion. Intet genforsøges automatisk.'
          : error.message
      );
    } finally {
      work.preparing = false;
    }
  }
}
