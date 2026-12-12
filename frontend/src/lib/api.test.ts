import { afterEach, expect, it, vi } from "vitest";
import {
  APIError,
  listNotes,
  registerUnauthorizedHandler,
  updateNote,
} from "./api";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body: unknown = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

it("notifies the unauthorized handler when a request comes back 401", async () => {
  stubFetch(401, { error: "session expired" });
  const onUnauthorized = vi.fn();
  const remove = registerUnauthorizedHandler(onUnauthorized);

  await expect(listNotes()).rejects.toThrow(APIError);
  expect(onUnauthorized).toHaveBeenCalledOnce();

  remove();
});

it("does not notify the unauthorized handler for other error statuses", async () => {
  stubFetch(500, { error: "boom" });
  const onUnauthorized = vi.fn();
  const remove = registerUnauthorizedHandler(onUnauthorized);

  await expect(listNotes()).rejects.toThrow(APIError);
  expect(onUnauthorized).not.toHaveBeenCalled();

  remove();
});

it("stops notifying once the handler has been unregistered", async () => {
  stubFetch(401);
  const onUnauthorized = vi.fn();
  const remove = registerUnauthorizedHandler(onUnauthorized);
  remove();

  await expect(listNotes()).rejects.toThrow(APIError);
  expect(onUnauthorized).not.toHaveBeenCalled();
});

it("sends the expected version only when one is given", async () => {
  stubFetch(200);
  const draft = { title: "t", content: "c", tags: [], favorite: false };
  await updateNote("n1", draft);
  await updateNote("n1", draft, "2026-01-01T00:00:00Z");
  const bodies = vi
    .mocked(fetch)
    .mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(bodies[0]).not.toHaveProperty("expectedUpdatedAt");
  expect(bodies[1].expectedUpdatedAt).toBe("2026-01-01T00:00:00Z");
});

it("turns a 409 into an APIError carrying the status", async () => {
  stubFetch(409, { error: "This note was changed elsewhere." });
  const draft = { title: "t", content: "c", tags: [], favorite: false };
  await expect(updateNote("n1", draft, "v")).rejects.toMatchObject({
    status: 409,
  });
});
