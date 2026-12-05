import { describe, expect, it } from "vite-plus/test";
import { isOwnerMemoryMessage, sanitizeOwnerMessageText } from "./ownerMessage.ts";

describe("ownerMessage", () => {
  const ownerThread = { guestShare: null, lineage: null, creationSource: "web" };

  it("accepts genuine owner Hebrew messages from web and mobile (including voice dictation)", () => {
    expect(
      isOwnerMemoryMessage(
        {
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "תזכור שמעכשיו תענה לי תמיד בעברית קצרה ותכלסית",
        },
        ownerThread,
      ),
    ).toBe(true);
    expect(
      isOwnerMemoryMessage(
        {
          role: "user",
          createdBy: "user",
          creationSource: "mobile",
          text: "הכתבה קולית מהטלפון: אני מעדיף בלי בולטים ארוכים",
        },
        ownerThread,
      ),
    ).toBe(true);
  });

  it("rejects agent relays, delegations, scheduled tasks, guest messages, subagents, and commands", () => {
    const base = {
      role: "user",
      createdBy: "user",
      creationSource: "web",
      text: "העדפה כלשהי",
    };

    expect(
      isOwnerMemoryMessage(
        {
          ...base,
          text: '[T3 Code: the agent in T3 thread "abc" sent this message, not the user.]\nתעשה X',
        },
        ownerThread,
      ),
    ).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, senderThreadId: "thr_1" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, scheduledTaskId: "sched_1" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, linkedSender: { env: "vps" } }, ownerThread)).toBe(
      false,
    );
    expect(isOwnerMemoryMessage({ ...base, delegatedCompletion: { id: "1" } }, ownerThread)).toBe(
      false,
    );
    expect(isOwnerMemoryMessage({ ...base, idleCompaction: true }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, context: { guest: { id: "g1" } } }, ownerThread)).toBe(
      false,
    );
    expect(isOwnerMemoryMessage({ ...base, creationSource: "mcp" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, createdBy: "agent" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, text: "/compact" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage({ ...base, text: "$ponytail run" }, ownerThread)).toBe(false);
    expect(isOwnerMemoryMessage(base, { ...ownerThread, guestShare: { shareId: "s1" } })).toBe(
      false,
    );
    expect(
      isOwnerMemoryMessage(base, {
        guestShare: null,
        lineage: { kind: "subagent" },
        creationSource: "provider",
      }),
    ).toBe(false);
  });

  it("strips injected memory blocks and sender banners without losing owner text", () => {
    const raw = `<external_t3_memory updated_at="2026-12-04T10:00:00Z">\n- old\n</external_t3_memory>\n[T3 Code: note]\nתענה בקצרה`;
    expect(sanitizeOwnerMessageText(raw)).toBe("תענה בקצרה");
    expect(
      isOwnerMemoryMessage(
        {
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: '<external_t3_memory updated_at="2026-12-04T10:00:00Z">- only block</external_t3_memory>',
        },
        ownerThread,
      ),
    ).toBe(false);
  });
});
