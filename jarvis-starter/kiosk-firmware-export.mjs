// Fixed, source-only ASTINUS LVGL 2 package. No device credentials, CA
// private keys, live data, executable code downloads or automatic flashing.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { verifiedKioskOrigin } from './kiosk-controller.mjs';

const root = new URL('./deploy/esp32/', import.meta.url);
const profiles = Object.freeze({
  '480x320': { hardware: 'ESP32-S3 N16R8 + ST7796 SPI + XPT2046', template: 'astinus-discovery-480x320.yaml' },
  '480x480': { hardware: 'Guition ESP32-S3-4848S040 RGB + GT911', template: 'astinus-discovery-480x480.yaml' },
});
const commonFiles = Object.freeze(['astinus_kiosk_logic.h', 'fonts/AtkinsonHyperlegible-Regular.ttf', 'fonts/OFL.txt', 'secrets.yaml.example', 'ota-local.yaml.example']);
const hash = data => createHash('sha256').update(data).digest('hex');

// Deterministic stored ZIP with only fixed ASCII relative paths, bounded bytes
// and no dependencies or shell invocation. CRC32 is the standard ZIP checksum.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function storedZip(files) {
  const local = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [name, data] of files) {
    if (!/^[a-zA-Z0-9._/-]+$/.test(name) || name.startsWith('/') || name.split('/').some(s => !s || s === '..' || s === '.')) throw new Error('Invalid fixed package path.');
    const path = Buffer.from(name, 'ascii'), crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // DOS date: 1980-01-01
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    local.push(header, path, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, path);
    centralSize += entry.length + path.length;
    offset += header.length + path.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

function replaceSubstitution(yaml, key, value) {
  const re = new RegExp('^  ' + key + ': "[^"\\n]*"$', 'gm');
  if ([...yaml.matchAll(re)].length !== 1) throw new Error('Firmware template substitution missing or ambiguous: ' + key);
  // Fixed keys; replace callback avoids $-expansion and JSON quoting is valid YAML.
  return yaml.replace(re, () => '  ' + key + ': ' + JSON.stringify(value));
}

export async function buildLvgl2FirmwareBundle({
  profile, serverUrl = 'https://astinus.local:8767', deviceName, friendlyName,
} = {}) {
  if (!Object.hasOwn(profiles, profile)) throw new Error('Vælg en konkret understøttet LVGL 2-hardwareprofil.');
  const board = profiles[profile];
  const origin = verifiedKioskOrigin(serverUrl);
  const url = new URL(origin);
  const files = new Map();
  let yaml = await readFile(new URL(board.template, root), 'utf8');
  yaml = replaceSubstitution(yaml, 'primary_host', url.hostname);
  yaml = replaceSubstitution(yaml, 'endpoint_port', url.port || '443');
  if (deviceName !== undefined) {
    const slug = String(deviceName).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '');
    if (!slug) throw new Error('Ugyldigt ESPHome-enhedsnavn.');
    yaml = replaceSubstitution(yaml, 'device_name', slug);
  }
  if (friendlyName !== undefined) {
    const label = String(friendlyName).replace(/[\x00-\x1f\x7f$\u0085\u2028\u2029]/g, ' ').trim().slice(0, 48) || 'ASTINUS Display';
    yaml = replaceSubstitution(yaml, 'friendly_name', label);
  }
  files.set(board.template, Buffer.from(yaml, 'utf8'));
  for (const name of commonFiles) files.set(name, await readFile(new URL(name, root)));
  files.set('BUILD-README.txt', Buffer.from([
    'ASTINUS LVGL 2 - kildepakke (ikke firmware-binær)',
    'Hardware: ' + board.hardware,
    'HTTPS: ' + origin,
    '1. Udpak alle filer i en separat mappe. Kontrollér board og GPIO/kalibrering.',
    '2. Kopiér secrets.yaml.example til secrets.yaml, og indsæt Wi-Fi og det eksisterende scoped kiosk-token lokalt.',
    '3. Tilføj KUN det offentlige CA-certifikat som ubuntu-ca.pem. Verificér HTTPS-værtsnavn.',
    '4. Brug ESPHome 2026.12.3: esphome config ' + board.template,
    '5. Byg: esphome compile ' + board.template,
    '6. Før installation: tag fuld flash-backup, kontrollér kalibrering og få ejerens særskilte godkendelse.',
    'Ingen secrets.yaml, CA-nøgle, certificeret binær, aktiv OTA eller flash er inkluderet.',
    'Valgfri ota-local.yaml.example er kun en lokal kladde; må ikke aktiveres uden særskilt godkendelse og verificeret USB-recovery.',
    'manifest.json indeholder SHA-256 af hver kildefil i denne pakke (ikke en signatur).',
    '',
  ].join('\n'), 'utf8'));
  const manifest = {
    format: 'astinus-lvgl2-source-1', firmwareVersion: '2.0-layout-dev.1',
    profile, hardware: board.hardware, origin, esphomeVersion: '2026.12.3',
    files: [...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: hash(bytes) })),
    requiresLocal: ['secrets.yaml', 'ubuntu-ca.pem'],
    installationAuthorized: false,
  };
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'));
  if ([...files.values()].reduce((sum, bytes) => sum + bytes.length, 0) > 512 * 1024) throw new Error('Firmwarekildepakken overskrider størrelsesgrænsen.');
  return { filename: 'astinus-lvgl2-' + profile + '.zip', bytes: storedZip(files) };
}
