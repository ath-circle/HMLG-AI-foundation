// The permanent custom marketplace (Wholesale: website-wholesale) is a production marketplace in Prompt Assistant:
// it is offered when a prompt is created, a prompt on it is Prod, and it draws no "test marketplace name" warning.
//   node scripts/prompt-assistant/test_marketplaces.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: production marketplaces");
const X = await bootClient();
const S = X.S;

T.ok(X.PROD.includes("website-wholesale") && X.PROD.includes("Wayfair"), "website-wholesale sits in the production list next to Wayfair: " + X.PROD.join(", "));
T.eq(X.isProd("website-wholesale"), true, "isProd('website-wholesale')");
T.eq(X.isProd("website-wholesale-test1014"), false, "a test copy of it is still a test");
T.eq(X.baseOf("website-wholesale-test1014"), "website-wholesale", "...of the base website-wholesale");

const P = X.clone(S.tpls.find((t) => t.calls === 2));
P.id = "p-ws"; P.name = "Wholesale-x"; P.airtableId = null; P.code = null; P.marketplace = "website-wholesale"; P.base = "website-wholesale";
S.tpls.push(P);
T.eq(X.isProd(P.marketplace), true, "a prompt on website-wholesale is Prod");
T.eq(X.runChecks(P).items.filter((i) => i.id === "name").length, 0, "and the 'test marketplace name' warning is gone");
const html = X.MODALS.new(X.newModalState({})).body;
T.ok(/<option[^>]*>website-wholesale<\/option>/.test(html), "the new-prompt dialog offers it in the Marketplace list");

process.exitCode = T.done() ? 1 : 0;
