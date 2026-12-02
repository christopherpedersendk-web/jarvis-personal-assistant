import { createHash, randomUUID } from 'node:crypto';
import { rejectSecrets } from './privacy.mjs';

const plain = value => value && typeof value === 'object' && !Array.isArray(value);

function keys(value, allowed) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error('Uventede stamdatafelter. Betalingsoplysninger og credentials må ikke gemmes her.');
  }
}

function text(value, max, required = true) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\x00-\x1f\x7f]/u.test(value) ||
    (required && !value.trim())
  ) {
    throw new Error('Et stamdatafelt mangler eller er ugyldigt.');
  }
  rejectSecrets(value);
  if (/(?:\d[ -]?){16,19}/u.test(value)) {
    throw new Error('Betalingskortnumre må ikke gemmes i stamdata.');
  }
  return value.trim();
}

function address(value) {
  keys(value, ['street', 'postalCode', 'city', 'country']);
  const normalized = {
    street: text(value.street, 160),
    postalCode: text(value.postalCode, 20),
    city: text(value.city, 100),
    country: text(value.country, 2).toUpperCase(),
  };
  if (!/^[A-Z]{2}$/.test(normalized.country)) {
    throw new Error('Land skal være en landekode på to bogstaver.');
  }
  return normalized;
}

export const emptyMasterData = () => ({
  revision: 0,
  profiles: [],
  defaultProfileId: null,
  history: [],
});

export function replaceMasterData(current, input, now = new Date().toISOString()) {
  keys(input, ['expectedRevision', 'profiles', 'defaultProfileId']);
  if (input.expectedRevision !== current.revision) {
    throw Object.assign(
      new Error('Stamdata er ændret. Hent den aktuelle revision før du gemmer.'),
      { status: 409 }
    );
  }
  if (!Array.isArray(input.profiles) || input.profiles.length > 8) {
    throw new Error('Højst otte adresseprofiler.');
  }
  const profiles = input.profiles.map(profile => {
    keys(profile, ['id', 'label', 'name', 'phone', 'email', 'delivery', 'billing']);
    const id = text(profile.id, 60);
    if (!/^[a-zA-Z0-9-]+$/.test(id)) {
      throw new Error('Ugyldigt profil-ID.');
    }
    const email = text(profile.email, 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Ugyldig e-mail.');
    }
    const phone = text(profile.phone, 30);
    if (!/^\+?[\d ()-]{6,30}$/.test(phone) || phone.replace(/\D/g, '').length > 15) {
      throw new Error('Ugyldigt telefonnummer.');
    }
    return {
      id,
      label: text(profile.label, 60),
      name: text(profile.name, 100),
      phone,
      email,
      delivery: address(profile.delivery),
      billing: profile.billing === null ? null : address(profile.billing),
    };
  });
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) {
    throw new Error('Profil-ID må kun forekomme én gang.');
  }
  if (input.defaultProfileId !== null && !profiles.some(profile => profile.id === input.defaultProfileId)) {
    throw new Error('Vælg en eksisterende standardadresse eller intet standardvalg.');
  }
  return {
    revision: current.revision + 1,
    profiles,
    defaultProfileId: input.defaultProfileId,
    history: [
      ...(current.history || []),
      {
        revision: current.revision + 1,
        at: now,
        operation: 'explicit_replace',
        profileCount: profiles.length,
      },
    ].slice(-100),
  };
}

export function masterDataFingerprint(data) {
  return createHash('sha256')
    .update(JSON.stringify([data.revision, data.profiles, data.defaultProfileId]))
    .digest('hex');
}

export function shareProfile(data, { profileId, expectedRevision, origin, allowedOrigins }) {
  if (expectedRevision !== data.revision) {
    throw new Error('Adresserevisionen er ændret.');
  }
  const parsed = new URL(origin);
  if (parsed.origin !== origin || parsed.protocol !== 'https:' || !allowedOrigins.includes(origin)) {
    throw new Error('Butikken er ikke godkendt til datadeling.');
  }
  const profile = data.profiles.find(item => item.id === profileId);
  if (!profile) {
    throw new Error('Vælg en gemt adresse.');
  }
  return {
    origin,
    revision: data.revision,
    fingerprint: masterDataFingerprint(data),
    profile: structuredClone(profile),
  };
}

// Reviews contain proposed PII only in process memory, never model history/logs.
export class MasterDataReviews {
  constructor({ read, write, now = () => Date.now() }) {
    Object.assign(this, { read, write, now });
    this.pending = new Map();
  }

  preview(input, identity) {
    const next = replaceMasterData(this.read(), input);
    if (this.pending.size >= 20) {
      for (const [id, review] of this.pending) {
        if (review.expires <= this.now()) this.pending.delete(id);
      }
    }
    if (this.pending.size >= 20) {
      throw new Error('For mange adressekladder.');
    }
    const id = randomUUID();
    this.pending.set(id, {
      input: structuredClone(input),
      identity,
      revision: this.read().revision,
      expires: this.now() + 120_000,
    });
    return {
      id,
      revision: next.revision,
      profiles: next.profiles.map(profile => ({ id: profile.id, label: profile.label })),
      defaultProfileId: next.defaultProfileId,
    };
  }

  async approve(id, identity) {
    const review = this.pending.get(id);
    this.pending.delete(id);
    if (
      !review ||
      review.identity !== identity ||
      review.expires <= this.now() ||
      review.revision !== this.read().revision
    ) {
      throw new Error('Adressereview er udløbet, ændret eller allerede brugt.');
    }
    return this.write(review.input);
  }

  clear() {
    this.pending.clear();
  }
}
