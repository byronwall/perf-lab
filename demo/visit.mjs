// Visits the shop for about 8 seconds: many page views, some searches and thumbs, a few imports.
const base = `http://127.0.0.1:${process.env.PORT ?? 4880}`, sleep = ms => new Promise(r => setTimeout(r, ms));
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, all = [];
await sleep(400); // the price service starts
const hit = (method, path) => all.push(fetch(base + path, { method }).then(r => r.text()).catch(e => console.error(path, e.cause?.code)));
for (let i = 0; i < 520; i++) {
  hit('GET', `/shop?page=${Math.floor(rnd() ** 2 * 60)}`);
  if (rnd() < 0.09) hit('GET', `/search?q=${Math.floor(rnd() * 90)}`);
  if (rnd() < 0.06) for (let k = 0; k < 3; k++) hit('POST', '/thumb');
  if (i % 90 === 60) hit('POST', '/import');
  await sleep(rnd() < 0.12 ? 1 : 6 + rnd() * 18);
}
await Promise.all(all);
