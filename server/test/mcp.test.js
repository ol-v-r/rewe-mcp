import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerTools } from '../lib.js';

test('MCP exposes product evidence and preserves structured uncertainty on cart errors', async () => {
  const server = new McpServer({name:'rewe-test',version:'1.0.0'});
  let afterWrite = false;
  registerTools(server, async (_method, params) => {
    if (afterWrite) throw Error('Connection lost');
    let body;
    if (params.path.startsWith('/shop/p/')) {
      body = '<h1>Bio Eier</h1><h2>Produktbeschreibung</h2><p>Ohne Kükentötung.</p><script id="pdpr-propstore-1">'+JSON.stringify({productData:{productId:'123',productName:'Bio Eier',listingId:'listing',pricing:{price:299}}})+'</script>';
    } else if (params.path === '/shop/') {
      body = "window.ReweBasket.id = 'basket'";
    } else if (params.method === 'POST') {
      afterWrite = true;
      throw Error('Write response lost');
    } else {
      body = JSON.stringify({lineItems:[],summary:{articlePrice:0}});
    }
    return {ok:true,status:200,body};
  });
  const client = new Client({name:'test-client',version:'1.0.0'});
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const tools = await client.listTools();
    assert.match(tools.tools.find(t=>t.name==='rewe_get_product').description,/null/);
    const result = await client.callTool({name:'rewe_get_product',arguments:{productId:'123'}});
    const product = JSON.parse(result.content[0].text);
    assert.equal(product.welfare.withoutChickCulling,true);
    assert.equal(product.priceEur,2.99);
    const failure = await client.callTool({name:'rewe_add_to_cart',arguments:{productId:'123',quantity:1}});
    assert.equal(failure.isError,true);
    const error = JSON.parse(failure.content[0].text);
    assert.equal(error.outcome,'unknown');
    assert.equal(error.safeToRepeatAdd,false);
    assert.equal(error.requestedQuantity,1);
  } finally {
    await client.close();
    await server.close();
  }
});
