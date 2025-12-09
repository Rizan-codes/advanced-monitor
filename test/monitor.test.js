const { checkSite } = require("../index");

test("checkSite returns ok or fail", async () => {
  const site = { id: "test", url: "https://example.com" };
  const res = await checkSite(site);
  expect(res).toHaveProperty("ok");
});
