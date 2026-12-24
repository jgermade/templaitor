// What is known of a passkey besides its key: who keeps it (from the AAGUID) and where it was created (from the
// User-Agent). Only to recognise it in the account page: none of it is verified, and nothing depends on it.

// AAGUIDs from the community list, github.com/passkeydeveloper/passkey-authenticator-aaguids
const PROVIDERS = {
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain (Managed)',
  '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
  '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
  '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
  '771b48fd-d3d4-4f74-9232-fc157ab0507a': 'Edge on Mac',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
  '531126d6-e717-415c-9320-3d9aa6981239': 'Dashlane',
  '50726f74-6f6e-5061-7373-50726f746f6e': 'Proton Pass',
  'b84e4048-15dc-4dd0-8640-f4f60813c8af': 'NordPass',
  'fdb141b2-5d84-443e-8a35-4698c205a502': 'KeePassXC',
  '0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6': 'Keeper',
  'b78a0a55-6ef8-d246-a042-ba0f6d55050c': 'LastPass',
  'f3809540-7f14-49c1-a8b3-8f813b225541': 'Enpass',
  '53414d53-554e-4700-0000-000000000000': 'Samsung Pass',
  'de503f9c-21a4-4f76-b4b7-558eb55c6f89': 'Devolutions',
  'a10c6dd9-465e-4226-8198-c7c44b91c555': 'Kaspersky Password Manager',
  'b35a26b2-8f6e-4697-ab1d-d44db4da28c6': 'Zoho Vault',
}
const YUBIKEYS = new Set([
  '19083c3d-8383-4b18-bc03-8f1c9ab2fd1b', '1ac71f64-468d-4fe0-bef1-0e5f2f551f18', '20ac7a17-c814-4833-93fe-539f0d5e3389',
  '24673149-6c86-42e7-98d9-433fb5b73296', '2fc0579f-8113-47ea-b116-bb5a8db9202a', '3124e301-f14e-4e38-876d-fbeeb090e7bf',
  '34744913-4f57-4e6e-a527-e9ec3c4b94e6', '34f5766d-1536-4a24-9033-0e294e510fb0', '3a662962-c6d4-4023-bebb-98ae92e78e20',
  '3b24bf49-1d45-4484-a917-13175df0867b', '4599062e-6926-4fe7-9566-9e8fb1aedaa0', '57f7de54-c807-4eab-b1c6-1c9be7984e92',
  '58276709-bb4b-4bb3-baf1-60eea99282a7', '5b0e46ba-db02-44ac-b979-ca9b84f5e335', '62e54e98-c209-4df3-b692-de71bb6a8528',
  '6ab56fad-881f-4a43-acb2-0be065924522', '6ec5cff2-a0f9-4169-945b-f33b563f7b99', '73bb0cd4-e502-49b8-9c6f-b59445bf720b',
  '7409272d-1ff9-4e10-9fc9-ac0019c124fd', '79f3c8ba-9e35-484b-8f47-53a5a0f5c630', '7b96457d-e3cd-432b-9ceb-c9fdd7ef7432',
  '7d1351a6-e097-4852-b8bf-c9ac5c9ce4a3', '83c47309-aabb-4108-8470-8be838b573cb', '85203421-48f9-4355-9bc8-8a53846e5083',
  '8c39ee86-7f9a-4a95-9ba3-f6b097e5c2ee', '905b4cb4-ed6f-4da9-92fc-45e0d4e9b5c7', '90636e1f-ef82-43bf-bdcf-5255f139d12f',
  '97e6a830-c952-4740-95fc-7c78dc97ce47', '9e66c661-e428-452a-a8fb-51f7ed088acf', 'a02167b9-ae71-4ac7-9a07-06432ebb6f1c',
  'a25342c0-3cdc-4414-8e46-f4807fca511c', 'ad08c78a-4e41-49b9-86a2-ac15b06899e2', 'b90e7dc1-316e-4fee-a25a-56a666a670fe',
  'c1f9a0bc-1dd2-404a-b27f-8e29047a43fd', 'c5ef55ff-ad9a-4b9f-b580-adebafe026d0', 'cb69481e-8ff7-4039-93ec-0a2729a154a8',
  'ce6bf97f-9f69-4ba7-9032-97adc6ca5cf1', 'd2fbd093-ee62-488d-9dad-1e36389f8826', 'd7781e5d-e353-46aa-afe2-3ca49f13332a',
  'd8522d9f-575b-4866-88a9-ba99fa02f35b', 'dd86a2da-86a0-4cbe-b462-4bd31f57bc6f', 'ee882879-721c-4913-9775-3dfcce97072a',
  'fa2b99dc-9e39-4257-8f92-4a30d23c4118', 'fcc0118f-cd45-435b-8da1-9782b2da0715', 'ff4dac45-ede8-4ec2-aced-cf66103f4335',
])

/** The password manager or security key that keeps a passkey, or null (some do not say) */
export function passkeyProvider(aaguid) {
  const id = String(aaguid || '').toLowerCase()
  return Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : YUBIKEYS.has(id) ? 'YubiKey' : null
}

// The first match wins: most browsers also name Chrome or Safari, and Android names Linux
const BROWSERS = [[/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'], [/(Firefox|FxiOS)\//, 'Firefox'], [/(Chrome|CriOS)\//, 'Chrome'], [/Safari\//, 'Safari']]
const SYSTEMS = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'], [/Macintosh/, 'Mac'], [/Linux/, 'Linux']]

/** User-Agent → { browser, os } (null when unknown; an iPad may say it is a Mac) */
export function deviceOf(userAgent) {
  const find = (list) => list.find(([re]) => re.test(String(userAgent || '')))?.[1] ?? null
  return { browser: find(BROWSERS), os: find(SYSTEMS) }
}
