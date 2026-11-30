// "Book pending charges as cleared" (checking accounts): pending charges arrive cleared in YNAB,
// still follow the bank when they post (tips) and are removed when the bank drops them.
// Posted charges and other accounts behave exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncAccountEngine } from "../src/sync/engine";
import { resetRunCache } from "../src/plaid/fetch";
import { makeWorld } from "./sim/world";

function setup(pendingCleared: boolean) {
  const w = makeWorld({ accounts: 3, history: 0 });
  const restore = w.install();
  const chk = w.accounts[0], card = w.accounts[2];
  for (const a of w.accounts) w.kvData.set(`cursor:${a.plaid_account_id}`, `${a.plaid_access_token}:0`);
  const setting = { nickname: chk.nickname, sync_enabled: true, backfill_enabled: false, sync_frequency_minutes: 15, audit_enabled: true, pending_cleared: pendingCleared };
  let run = 0;
  const sync = async (acct = chk, s: any = setting) => { resetRunCache(); const r = await syncAccountEngine(w.env, acct as any, [], { trigger: "test", runId: "r" + ++run, accountSetting: s }); assert.equal(r.status, "ok", JSON.stringify(r).slice(0, 400)); return r; };
  const add = (acct: any, amount: number, name: string, pending: boolean, extra: any = {}) => {
    const t = { ...w.addPlaid(acct, w.today, amount, name, pending), ...extra };
    w.plaidTxns[w.plaidTxns.length - 1] = t; w.changeLog.push({ kind: "added", t }); return t;
  };
  const drop = (t: any) => { w.plaidTxns.splice(w.plaidTxns.indexOf(t), 1); w.changeLog.push({ kind: "removed", t }); };
  const rows = (acct: any) => w.activeYnabRows().filter(r => r.account_id === acct.ynab_account_id);
  return { w, restore, chk, card, sync, add, drop, rows };
}

test("pending charges come in cleared, posting keeps the row (tip applied), a dropped hold is removed", async () => {
  const { w, restore, chk, sync, add, drop, rows } = setup(true);
  try {
    const diner = add(chk, 40, "Diner", true);
    const hold = add(chk, 75, "Gas Hold", true);
    await sync();
    assert.deepEqual(rows(chk).map(r => [r.amount, r.cleared]).sort(), [[-40000, "cleared"], [-75000, "cleared"]]);
    const dinerRow = rows(chk).find(r => r.amount === -40000)!.id;
    // Diner posts with a tip; the gas hold is dropped.
    drop(diner);
    const posted = { ...w.addPlaid(chk, w.today, 48, "Diner", false), pending_transaction_id: diner.transaction_id };
    w.plaidTxns[w.plaidTxns.length - 1] = posted; w.changeLog.push({ kind: "added", t: posted });
    drop(hold);
    await sync();
    const after = rows(chk);
    assert.equal(after.length, 1, JSON.stringify(after));
    assert.equal(after[0].id, dinerRow, "same row");
    assert.equal(after[0].amount, -48000, "the bank's final amount");
    assert.equal(after[0].cleared, "cleared");
    assert.ok(!after[0].memo, "the Pending note goes once posted");
  } finally { restore(); }
});

test("posted charges are never removed, and with the setting off nothing changes", async () => {
  const on = setup(true);
  try {
    on.add(on.chk, 12, "Cafe", false);
    const p = on.add(on.chk, 20, "Store", true);
    await on.sync();
    await on.sync(); await on.sync();
    assert.deepEqual(on.rows(on.chk).map(r => [r.amount, r.cleared]).sort(), [[-12000, "cleared"], [-20000, "cleared"]], "still pending at the bank: kept");
    void p;
  } finally { on.restore(); }
  const off = setup(false);
  try {
    const p = off.add(off.chk, 20, "Store", true);
    await off.sync();
    assert.equal(off.rows(off.chk)[0].cleared, "uncleared", "default unchanged");
    off.rows(off.chk)[0].cleared = "cleared";                 // cleared by hand
    off.drop(p);
    await off.sync();
    assert.equal(off.rows(off.chk).length, 1, "a hand-cleared pending row is still left alone when the setting is off");
  } finally { off.restore(); }
});

test("credit cards ignore the setting", async () => {
  const { restore, card, sync, add, rows } = setup(true);
  try {
    add(card, 30, "Shop", true);
    await sync(card, { nickname: card.nickname, sync_enabled: true, backfill_enabled: true, sync_frequency_minutes: 15, audit_enabled: true, pending_cleared: true });
    assert.ok(rows(card).every(r => r.cleared === "uncleared"), JSON.stringify(rows(card)));
  } finally { restore(); }
});
