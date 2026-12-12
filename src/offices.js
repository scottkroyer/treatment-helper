// Local coverage offices (dataset `localOffices`, schema 1.1): the county lookup page, health
// authority or intake line for a state or province. Optional in the data; gaps mean "none listed".

/** Records for one region, in dataset order. Never throws on a bundle without the array. */
export function officesFor(bundle, region) {
  if (!bundle || !region || !Array.isArray(bundle.localOffices)) return [];
  return bundle.localOffices.filter((o) => o && o.region === region && typeof o.url === 'string' && /^https:\/\//.test(o.url));
}
