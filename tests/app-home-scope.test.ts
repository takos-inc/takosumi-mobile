import { expect, test } from "bun:test";
import { reconcileScopedHome, type ScopedHome } from "../src/scoped-home.ts";

test("home refresh cannot carry the previous account's app list into a new session", () => {
  const homeA = { apps: [{ capsuleId: "same-app", url: "https://a.example/" }] };
  const homeB = { apps: [{ capsuleId: "same-app", url: "https://b.example/" }] };
  let scoped: ScopedHome<typeof homeA> = { scope: "operator\0account-a", home: homeA };

  scoped = reconcileScopedHome({
    nextScope: "operator\0account-b",
    nextHome: homeA,
    nextHomeScope: "operator\0account-a",
  });
  expect(scoped).toEqual({ scope: "operator\0account-b" });

  // A session refresh can rerender B while the controller still carries the
  // identical A object; ownership is never inferred from object freshness.
  scoped = reconcileScopedHome({
    nextScope: "operator\0account-b",
    nextHome: homeA,
    nextHomeScope: "operator\0account-a",
  });
  expect(scoped).toEqual({ scope: "operator\0account-b" });

  scoped = reconcileScopedHome({
    nextScope: "operator\0account-b",
    nextHome: homeB,
    nextHomeScope: "operator\0account-b",
  });
  expect(scoped).toEqual({ scope: "operator\0account-b", home: homeB });
});

test("a late response tagged for A cannot replace B's home", () => {
  const homeA = { apps: [{ capsuleId: "same-app", url: "https://a.example/" }] };
  expect(reconcileScopedHome({
    nextScope: "operator\0account-b",
    nextHome: homeA,
    nextHomeScope: "operator\0account-a",
  })).toEqual({ scope: "operator\0account-b" });
});

test("a new account's home can be adopted in the same update as its session", () => {
  const homeB = { apps: [{ capsuleId: "same-app", url: "https://b.example/" }] };
  expect(reconcileScopedHome({
    nextScope: "operator\0account-b",
    nextHome: homeB,
    nextHomeScope: "operator\0account-b",
  })).toEqual({ scope: "operator\0account-b", home: homeB });
});
