import { parse } from 'node-html-parser';

const clean = value => typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '';
const key = value => clean(value).toLocaleLowerCase('de').replace(/[:：]$/, '').trim();
const fieldNames = new Map([
  ['eigenschaften', 'properties'], ['produktbeschreibung', 'description'],
  ['zutaten', 'ingredients'], ['zutatenverzeichnis', 'ingredients'],
  ['allergene', 'allergens'], ['allergenhinweise', 'allergens'],
  ['ursprungsland', 'origin'], ['herkunft', 'origin'], ['herkunftsland', 'origin'],
  ['herkunftsregion', 'origin'], ['region', 'origin'], ['ort der erzeugung', 'origin'],
  ['geboren in', 'origin'], ['aufgezogen in', 'origin'], ['geschlachtet in', 'origin'],
  ['gewichtsklasse eier', 'eggSize'], ['gewichtsklasse', 'eggSize'],
  ['haltungsform', 'housing'], ['tierwohl', 'housing'],
  ['öko kontrollstelle', 'organicControl'], ['öko-kontrollstelle', 'organicControl'],
  ['ökokontrollstelle', 'organicControl'], ['bio-kontrollstelle', 'organicControl'],
  ['nettofüllmenge', 'packSize'], ['inhalt', 'packSize'], ['füllmenge', 'packSize'],
  ['kontaktname', 'contactName'], ['kontaktadresse', 'contactAddress'],
  ['marke', 'brand'], ['nährwerte', 'nutrition'], ['nährwertangaben', 'nutrition'],
]);

// Read only the product's content, excluding navigation and recommendation cards.
// Keep the original label/value pairs so callers can assess the evidence themselves.
function sectionsFromHtml(root) {
  root.querySelectorAll('script,style,noscript,nav,header,footer,aside,button,svg,form').forEach(n => n.remove());
  root.querySelectorAll('[class*="recommend"],[id*="recommend"],[class*="Recommendation"], [id^="plr-"]').forEach(n => n.remove());
  const sections = [];
  let current = null;
  let started = false;
  let stopped = false;
  const append = value => { if (started && !stopped && current && clean(value)) current.parts.push(clean(value)); };
  function walk(node) {
    if (stopped) return;
    if (node.nodeType === 3) { append(node.text); return; }
    const tag = node.tagName?.toLowerCase();
    const value = clean(node.text);
    if (tag === 'h1') {
      if (started) { stopped = true; return; }
      started = true;
      current = { label: 'title', parts: [value] };
      sections.push(current);
      return;
    }
    if (!started) { for (const child of node.childNodes || []) walk(child); return; }
    if (/^h[2-6]$/.test(tag || '') || ['dt', 'th'].includes(tag) ||
        (['strong', 'b', 'span', 'p'].includes(tag) && /[:：]$/.test(value) && value.length < 80) ||
        (['dt','th','strong','b','span','p','div'].includes(tag) && fieldNames.has(key(value)) && value.length < 80)) {
      if (/^(das könnte|ähnliche produkte|weitere produkte|empfehlungen|dazu passt|kunden kauften|zuletzt angesehen|rezepte)/i.test(value)) {
        stopped = true; return;
      }
      current = { label: value, parts: [] };
      sections.push(current);
      return;
    }
    if (tag === 'img') {
      // Do not guess from image filenames. Only explicit seal text is evidence.
      const alt = clean(node.getAttribute('alt'));
      if (/^(?:Haltungsform\s*(?:Stufe\s*)?[1-5]\b|(?:EU[- ]?)?Bio[- ](?:Siegel|Logo)\b|Ohne Kükentöt)/i.test(alt)) {
        sections.push({ label: 'Produktkennzeichnung (Bild-Alternativtext)', parts: [alt] });
      }
      return;
    }
    for (const child of node.childNodes || []) walk(child);
  }
  walk(root);
  return sections.map(s => ({ label: s.label, value: clean(s.parts.join(' ')) })).filter(s => s.value);
}

export function extractProductDetails(html, data) {
  const sections = sectionsFromHtml(parse(html));
  const fields = sections.filter(s => fieldNames.has(key(s.label)));
  const values = name => fields.filter(s => fieldNames.get(key(s.label)) === name);
  const title = clean(data.productName) || sections.find(s => s.label === 'title')?.value || null;
  const description = values('description').map(s => s.value).join('\n') || null;
  // In pre-heading content the title can be followed by price/navigation text. Use
  // productData.productName for claims, not that whole pre-heading section.
  const claims = [
    ...(title ? [{ label: 'Produktname', value: title }] : []),
    ...values('properties'), ...values('housing'), ...values('description'),
    ...values('organicControl'),
    ...sections.filter(s => s.label === 'Produktkennzeichnung (Bild-Alternativtext)'),
  ];
  const housingEvidence = claims.flatMap(s => {
    const explicit = /^(haltungsform|tierwohl)$/.test(key(s.label))
      ? s.value.match(/^\s*(?:Stufe\s*)?([1-5])\b/i) : null;
    if (/(?:nicht|kein\w*)\s+(?:\w+\s+){0,3}(?:Haltungsform|Tierwohl)/i.test(s.value)) return [];
    const matches = [...s.value.matchAll(/\b(?:Haltungsform|Tierwohl)(?:[-\s]*(?:Stufe|Level))?[-\s:]*([1-5])\b/gi)];
    const levels = [...new Set([...(explicit ? [+explicit[1]] : []), ...matches.map(m => +m[1])])];
    return levels.map(level => ({ level, source: s.label, text: s.value }));
  });
  const levels = [...new Set(housingEvidence.map(e => e.level))];
  const organicEvidence = claims.filter(s =>
    (/\bBio\b/i.test(s.value) && !/\b(?:nicht|kein\w*)\s+(?:\w+\s+){0,2}Bio\b/i.test(s.value) &&
      ['Produktname', 'Eigenschaften', 'Produktkennzeichnung (Bild-Alternativtext)'].some(l => key(l) === key(s.label))) ||
    (fieldNames.get(key(s.label)) === 'organicControl' && /\b[A-Z]{2}[- ]ÖKO[- ]\d{3}\b/i.test(s.value))
  );
  const chickEvidence = claims.filter(s => /\bohne\s+K[üu]ken(?:t[öo]ten|t[öo]tung)\b/i.test(s.value));
  const chickConflict = claims.some(s => /(?:nicht|kein\w*)\s+(?:\w+\s+){0,3}ohne\s+K[üu]ken|(?:nicht|keine?)\s+(?:garantiert|garantie|gewährleistet|zugesichert)/i.test(s.value));
  const warnings = [];
  if (levels.length > 1) warnings.push('Conflicting Haltungsform levels; inspect evidence.');
  if (chickConflict) warnings.push('Negated chick-culling claim; inspect evidence.');
  if (!fields.length) warnings.push('No recognized product detail fields found; page structure may have changed.');
  const origin = values('origin').map(s => ({ label: s.label, text: s.value }));
  const size = values('eggSize');
  return {
    description,
    brand: clean(data.brand?.name ?? data.brand) || values('brand')[0]?.value || null,
    packSize: clean(data.grammage) || values('packSize')[0]?.value || null,
    ingredients: values('ingredients').map(s => s.value).join('\n') || null,
    allergens: values('allergens').map(s => s.value).join('\n') || null,
    nutrition: values('nutrition').map(s => s.value).join('\n') || null,
    welfare: {
      housingLevel: levels.length === 1 ? levels[0] : null,
      housingEvidence,
      organic: organicEvidence.length ? true : null,
      organicEvidence: organicEvidence.map(s => ({ source: s.label, text: s.value })),
      withoutChickCulling: chickEvidence.length && !chickConflict ? true : null,
      chickCullingEvidence: chickEvidence.map(s => ({ source: s.label, text: s.value })),
    },
    eggSize: size[0]?.value || null,
    origin,
    regionality: 'not_assessed',
    productInformation: sections.filter(s => s.label !== 'title').map(s => ({ label: s.label, value: s.value.slice(0, 10000) })),
    warnings,
    metadataNote: 'null/empty means unverified, not false. Supplier addresses and a Regional label do not establish local origin. Extracted metadata does not decide which products to buy.',
  };
}
