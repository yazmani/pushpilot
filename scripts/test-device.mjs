// Shared by the live suites: list the account's devices before a run, and
// afterwards remove only the device that run created. A fresh browser profile
// can take over an abandoned device with the same name (abandonedTwin in
// src/background/services/account.ts); that one belongs to the user and stays.

const API = 'https://api.pushbullet.com/v2/devices';

/** Idens of every active device on the account. */
export async function activeDeviceIdens(token) {
  const idens = new Set();
  let cursor;
  do {
    const res = await fetch(`${API}?active=true${cursor ? `&cursor=${cursor}` : ''}`, { headers: { 'Access-Token': token } });
    if (!res.ok) throw new Error(`listing devices: ${res.status}`);
    const page = await res.json();
    for (const d of page.devices) if (d.active) idens.add(d.iden);
    cursor = page.cursor;
  } while (cursor);
  return idens;
}

/** Removes the run's device unless it was in `before`; says what it did. */
export async function removeTestDevice(token, iden, before) {
  if (!iden) return;
  if (before.has(iden)) return console.log(`     kept device ${iden}: it existed before this run`);
  const res = await fetch(`${API}/${iden}`, { method: 'DELETE', headers: { 'Access-Token': token } });
  if (!res.ok) throw new Error(`${res.status}, remove ${iden} by hand in Settings › Devices`);
  console.log(`     removed test device ${iden}`);
}
