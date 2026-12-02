import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractProductDetails } from '../product-details.js';
import { createShop } from '../shop.js';

// Synthetic markup modeled on REWE's public headings; not a captured live page.
const page = (name, body) => `<html><nav>Bio Haltungsform 4 ohne Kükentöten</nav><h1>${name}</h1>${body}<h2>Ähnliche Produkte</h2><h3>Eigenschaften:</h3><p>Bio Haltungsform 4</p></html>`;
const details = (body, name = 'Eier 6 Stück') => extractProductDetails(page(name, body), { productName: name });

test('extracts egg evidence, certification, size and origin without treating supplier address as origin', () => {
  const p = details('<h2>Produktbeschreibung</h2><p>Eier ohne Kükentöten.</p><h2>Artikeldetails</h2><h2>Kontakt</h2><h3>Eigenschaften:</h3><p>Bio, Regional</p><h3>Gewichtsklasse Eier:</h3><p>mind. M</p><h3>Öko Kontrollstelle:</h3><p>DE-ÖKO-044</p><h3>Ort der Erzeugung:</h3><p>EU-/Nicht-EU-Landwirtschaft</p><h3>Kontaktadresse:</h3><p>Berlin, Deutschland</p>');
  assert.equal(p.welfare.organic, true);
  assert.equal(p.welfare.withoutChickCulling, true);
  assert.equal(p.welfare.housingLevel, null);
  assert.equal(p.eggSize, 'mind. M');
  assert.deepEqual(p.origin, [{label:'Ort der Erzeugung:',text:'EU-/Nicht-EU-Landwirtschaft'}]);
  assert.equal(p.regionality, 'not_assessed');
  assert.match(p.welfare.chickCullingEvidence[0].text, /ohne Kükentöten/);
});

test('recommendations, navigation, scripts, ingredients and addresses do not establish welfare or origin', () => {
  const p = details('<script>"Bio Haltungsform 4"</script><h3>Zutaten:</h3><p>Bio-Milch</p><h3>Kontaktadresse:</h3><p>Regional Bio GmbH, Deutschland</p>');
  assert.equal(p.welfare.organic, null);
  assert.equal(p.welfare.housingLevel, null);
  assert.equal(p.welfare.withoutChickCulling, null);
  assert.deepEqual(p.origin, []);
  assert.equal(p.ingredients, 'Bio-Milch');
});

test('extracts all explicit welfare levels without applying a selection policy', () => {
  for (const n of [1,2,3,4,5]) {
    const p = details(`<h3>Haltungsform:</h3><p>Stufe ${n}</p>`);
    assert.equal(p.welfare.housingLevel, n);
    assert.equal(p.welfare.housingEvidence[0].text, `Stufe ${n}`);
  }
});

test('conflicting or negated claims remain unverified', () => {
  const p = details('<h2>Produktbeschreibung</h2><p>Nicht ohne Kükentötung. Keine Haltungsform 4.</p><h3>Eigenschaften:</h3><p>Haltungsform 2, Haltungsform 3</p>');
  assert.equal(p.welfare.withoutChickCulling, null);
  assert.equal(p.welfare.housingLevel, null);
  assert.ok(p.warnings.length >= 2);
});

test('definition lists retain origin separately from supplier and extract allergens', () => {
  const p = details('<dl><dt>Ursprungsland</dt><dd>Spanien</dd><dt>Kontaktadresse</dt><dd>Hamburg</dd><dt>Allergene</dt><dd>Enthält MILCH.</dd></dl>');
  assert.equal(p.origin[0].text, 'Spanien');
  assert.equal(p.allergens, 'Enthält MILCH.');
});

function fakeShop({initial = 1, loseWriteResponse = false, failVerification = false, ignoreWrite = false, noBasket = false, unavailable = false} = {}) {
  let quantity = initial;
  let writes = 0;
  let afterWrite = false;
  const data = {productId:'123',productName:'REWE Bio Eier',listingId: unavailable ? null : 'listing-123',marketCode:'market',pricing:{price:299,regularPrice:349},grammage:'6 Stück'};
  const html = page(data.productName, '<h2>Produktbeschreibung</h2><p>Ohne Kükentötung.</p>') + `<script id="pdpr-propstore-1">${JSON.stringify({productData:data})}</script>`;
  const bridge = async (_method, params) => {
    const reply = (body, status = 200) => ({body:typeof body==='string'?body:JSON.stringify(body),status,ok:status<400});
    if (params.path.startsWith('/shop/p/')) return reply(html);
    if (params.path === '/shop/') return reply(noBasket ? '' : "window.ReweBasket.id = 'basket-123'");
    if (params.method === 'POST' || params.method === 'DELETE') {
      writes++; afterWrite = true;
      if (!ignoreWrite) quantity = params.method === 'DELETE' ? 0 : params.body.quantity;
      if (loseWriteResponse) throw Error('Connection lost after request');
      return reply({});
    }
    if (params.path.startsWith('/shop/api/baskets/')) {
      if (afterWrite && failVerification) throw Error('Read failed');
      return reply({lineItems:quantity ? [{product:{productId:'123',title:'Eier'},quantity,price:299,totalPrice:299*quantity}] : [],summary:{articlePrice:299*quantity}});
    }
    throw Error('Unexpected request '+params.path);
  };
  return {shop:createShop(bridge), writes:()=>writes, quantity:()=>quantity};
}

test('product details include pricing and evidence even for an unlisted product', async () => {
  const {shop} = fakeShop({unavailable:true});
  const p = await shop.product({productId:'123'});
  assert.equal(p.priceEur,2.99);
  assert.equal(p.regularPriceEur,3.49);
  assert.equal(p.available,false);
  assert.equal(p.welfare.organic,true);
  assert.equal(p.welfare.withoutChickCulling,true);
  assert.equal(p.packSize,'6 Stück');
});

test('lost mutation response is reconciled by reading cart, without a second write', async () => {
  const f = fakeShop({loseWriteResponse:true});
  const result = await f.shop.addToCart({productId:'123',quantity:2});
  assert.equal(result.quantity,3);
  assert.equal(result.verified,true);
  assert.match(result.mutationWarning,/Connection lost/);
  assert.equal(f.writes(),1);
});

test('unverifiable change exposes uncertainty and does not retry', async () => {
  const f = fakeShop({loseWriteResponse:true,failVerification:true});
  await assert.rejects(f.shop.addToCart({productId:'123'}), e => e.details.outcome==='unknown' && e.details.safeToRepeatAdd===false);
  assert.equal(f.writes(),1);
});

test('server refusing or clamping quantity returns observed mismatch, not claimed success', async () => {
  const f = fakeShop({ignoreWrite:true});
  await assert.rejects(f.shop.setQuantity({productId:'123',quantity:4}), e => e.details.quantity===1 && e.details.requestedQuantity===4 && !e.details.verified);
  assert.equal(f.writes(),1);
});

test('concurrent adds in one server do not lose an addition', async () => {
  const f = fakeShop();
  await Promise.all([f.shop.addToCart({productId:'123'}),f.shop.addToCart({productId:'123',quantity:2})]);
  assert.equal(f.quantity(),4);
  assert.equal(f.writes(),2);
});

test('absolute set is idempotent and removal is verified', async () => {
  const f = fakeShop();
  await f.shop.setQuantity({productId:'123',quantity:1});
  assert.equal(f.writes(),0);
  const result = await f.shop.setQuantity({productId:'123',quantity:0});
  assert.equal(result.verified,true);
  assert.equal(result.quantity,0);
  await f.shop.setQuantity({productId:'123',quantity:0});
  assert.equal(f.writes(),1);
});

test('unknown cart and invalid/overflow quantity never send a mutation', async () => {
  const missing = fakeShop({noBasket:true});
  await assert.rejects(missing.shop.addToCart({productId:'123'}), /Cannot verify/);
  assert.equal(missing.writes(),0);
  const full = fakeShop({initial:50});
  await assert.rejects(full.shop.addToCart({productId:'123'}), /between/);
  await assert.rejects(full.shop.setQuantity({productId:'123',quantity:-1}), /between/);
  assert.equal(full.writes(),0);
});

test('a claim that cannot be guaranteed is not treated as verified', () => {
  const p = details('<h2>Produktbeschreibung</h2><p>Ohne Kükentöten kann nicht garantiert werden.</p>');
  assert.equal(p.welfare.withoutChickCulling,null);
});
