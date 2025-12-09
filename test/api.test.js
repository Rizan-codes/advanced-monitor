const request = require("supertest");
const app = require("../index");

test("GET /api/status returns sites", async () => {
  const res = await request("http://localhost:3000").get("/api/status");
  expect(res.statusCode).toBe(200);
});
