import { demo, one, pool, scope, secret, tx } from "../apps/api/db";
import { register } from "../apps/api/auth";
import { saveDeal } from "../apps/api/crm";
import { fixture } from "../apps/api/ai";
import { ingest } from "../apps/api/leads";
import { createPair, example } from "../apps/api/outreach";
import { day, stages } from "../packages/shared/index";
const date = (delta: number) => new Date(Date.now() + delta * 86400000);
export async function seed() {
  if (!demo || process.env.NODE_ENV === "production")
    throw Error("Seed only in demo or tests");
  for (const email of ["alex@example.test", "ravi@example.test"]) {
    if (await one("SELECT id FROM users WHERE email=?", [email])) continue;
    const { w } = await register(
      email,
      process.env.DEMO_PASSWORD || secret(),
      email.startsWith("alex") ? "CI360Degrees Studio" : "Orchid Partners",
      "UTC",
      true,
    );
    await tx(async (db) => {
      const s = scope(w, db);
      const reps = [];
      for (const name of ["BD1", "BD2", "BD3", "BD4"])
        reps.push(await s.add("reps", { name }));
      const names =
        "Meridian Labs|Atlas Group|Northstar Energy|Kinetic Health|Solstice Systems|Summit Energy|Arcadia Systems|Stream Group|Orchard Medical|Cedar Freight|River Analytics|Quartz Foods|Apex Retail|Brightworks|Vivid Studios|Lumen Design|Fairview Media|Elm Partners|Lakeview Systems|Forge Tools|Foundry Health|Cloudline Group|Delta Textiles|Vale Engineering|Lotus Manufacturing|Aster Homes".split(
          "|",
        );
      for (const [i, name] of names.entries()) {
        const stage =
          stages[
            [
              2, 3, 1, 4, 0, 3, 1, 1, 0, 0, 2, 0, 1, 1, 3, 2, 0, 4, 0, 1, 2, 1,
              0, 0, 5, 5,
            ][i]
          ];
        const title =
          [
            "Schedule demo",
            "Review proposal",
            "Send introduction",
            "Confirm terms",
            "Find contact",
            "Send introduction",
            "Find contact",
            "Review proposal",
          ][i] || "Follow up";
        const { id } = await saveDeal(s, {
          name,
          stage,
          repId: reps[i % 4],
          amount:
            [2500, 3000, 3500, 4000, 4500, 6000, 9500, 13000][i] ||
            (i >= 24 ? 6500 : 10500),
          currency: "USD",
          title,
          due: day("UTC", date(i < 5 ? i - 4 : i + 1)),
          notes: "Review the latest discovery notes and agree on next steps.",
        });
        const lastAt = date([0, 5, 6, 7].includes(i) ? -8 : -2);
        await s.update("companies", id, { lastAt, created: date(-30 + i / 2) });
        await s.add("activities", {
          companyId: id,
          kind: "Call",
          note: "Reviewed priorities for the next quarter.",
          created: lastAt,
        });
      }
      for (const [name, amount] of [
        ["Discovery workshop", 1500],
        ["Market assessment", 3000],
        ["Strategy sprint", 4500],
        ["Quarterly advisory", 8000],
      ])
        await s.add("prices", { name, amount, currency: "USD" });
      for (const [category, title, body] of [
        [
          "Hiring",
          "Meridian Labs expands its research team",
          "Ten lab positions opened in Ahmedabad. Check in with the operations team.",
        ],
        [
          "Expansion",
          "Atlas Group opens a regional office",
          "The new location brings sales and operations together.",
        ],
        [
          "Product",
          "Northstar announces solar pilot",
          "The first installation is scheduled for the next quarter.",
        ],
        [
          "Leadership",
          "Kinetic Health appoints a new CEO",
          "The clinical team is preparing a new strategy.",
        ],
      ])
        await s.add("news", { category, title, body, posted: day("UTC") });
      for (const [category, title, body] of [
        [
          "Deck",
          "Company presentation",
          "An introduction to our approach and the teams we help.",
        ],
        [
          "Playbook",
          "Discovery call guide",
          "Confirm the business need, timeline and decision makers.",
        ],
        [
          "Template",
          "First contact",
          "Thank you for considering our team. Could we compare notes next week?",
        ],
        [
          "Checklist",
          "Proposal checklist",
          "Verify scope, delivery dates, price and approval steps.",
        ],
      ])
        await s.add("resources", { category, title, body, posted: day("UTC") });
      const ruleId = await s.add("rules", {
        brief:
          "Find logistics and manufacturing companies expanding in the UAE. Include public company sites and approved business directories.",
        zone: "UTC",
        startAt: "09:00",
        enabled: 1,
      });
      const url = "https://directory.example/exhibitors";
      await s.add("sources", { ruleId, url });
      const runId = await s.add("runs", {
        ruleId,
        status: "complete",
        pages: 1,
        localDay: day("UTC", date(-1)),
        duplicates: 9,
      });
      for (const [i, name] of [
        "DuneLine Logistics",
        "Harbor Forge",
        "Cedar Insight",
        "Oasis Packaging",
        "Azure Supply",
      ].entries()) {
        const lead = fixture(name, [92, 87, 81, 74, 90][i]);
        const key = await ingest(
          s,
          runId,
          { autoAdd: i === 4, threshold: 85 },
          lead,
          url,
        );
        if (i === 4) {
          const people = await s.list(
            "SELECT * FROM contacts WHERE w=? AND candidateId=?",
            [key],
          );
          for (const c of people) {
            await s.update("contacts", c.id, { verified: 1 });
            await createPair(
              s,
              c,
              "Alex",
              example(c.name, name, {
                contactId: c.id,
                offer: "a discovery workshop",
                cta: "Would Thursday work for a short call?",
                tone: "Warm",
                sender: "Alex",
              }),
            );
          }
        }
      }
    });
  }
}
if (process.argv[1]?.endsWith("seed.ts"))
  await seed().finally(() => pool.end());
