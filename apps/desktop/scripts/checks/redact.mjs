// What is taken out of a page's words before the model reads them (packages/browser/src/redact.ts). Tokens are put together here, so that this
// file holds none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { cleaner, cleanJson, cutTo, HIDDEN, keptAddress, lined, MIN_VALUE, secretField, secretName } from "../../../../packages/browser/dist/redact.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

const clean = cleaner();
const GH = `gh${"p_"}${"a1B2".repeat(9)}`;
const JWT = ["eyJhbGciOiJIUzI1", "eyJzdWIiOiIxMjM0", "c2lnbmF0dXJl"].join(".");

test("a token by its shape, wherever it stands and however many", () => {
	assert.equal(clean(`one ${GH} two ${JWT}, three`), `one ${HIDDEN} two ${HIDDEN}, three`);
	const block = (end) => `-----BEGIN ${"PRIVATE"} KEY-----\nMIIBVwIBADANBg\nabcdef${end}`;
	assert.equal(clean(`x ${block(`\n-----END ${"PRIVATE"} KEY-----`)} y`), `x ${HIDDEN} y`, "all of a key's block, not its first line");
	assert.equal(clean(block("")), HIDDEN);
});

test("an address loses what stands under a secret's name, and keeps the rest", () => {
	assert.equal(clean("GET http://localhost:3000/a?page=2&token=abc&sort=up 404"), `GET http://localhost:3000/a?page=2&token=${HIDDEN}&sort=up 404`);
	assert.equal(clean("/cb?code=xyz&state=1#access_token=q&x=1"), `/cb?code=${HIDDEN}&state=${HIDDEN}#${"access_token"}=${HIDDEN}&x=1`, "a sign-in's callback: `state` and `id_token` too (ADR-0069)");
	assert.equal(clean("/cb#id_token=q&state=s&page=2"), `/cb#id_token=${HIDDEN}&state=${HIDDEN}&page=2`);
	assert.equal(clean("/a?user%5Bapi_key%5D=1&sessionId=3&page=2"), `/a?user%5Bapi_key%5D=${HIDDEN}&sessionId=${HIDDEN}&page=2`);
	assert.equal(clean(`/a?${"apiKey"}=abc12345&page=2`), `/a?${HIDDEN}`, "the shapes' own rule takes the rest of the word with it: more, not less");
	assert.equal(clean("http://me:pw@localhost/"), `http://${HIDDEN}@localhost/`);
	assert.equal(clean("/a?monkey=1&keyboard=2&author=x"), "/a?monkey=1&keyboard=2&author=x");
});

test("headers, and names in an object written as text, at any depth of quoting", () => {
	assert.equal(clean("Authorization: Bearer abcdefgh\nnext"), `Authorization: ${HIDDEN}\nnext`);
	assert.equal(clean("cookie: a=b; c=d"), `cookie: ${HIDDEN}`);
	assert.equal(clean('{"password":"x\\"y","n":1}'), `{"password":"${HIDDEN}","n":1}`);
	const deep = JSON.stringify({ body: JSON.stringify({ token: "abc", inner: JSON.stringify({ secret: "zq\"zj", ok: "kept" }) }) });
	assert.doesNotMatch(clean(deep), /abc|zq|zj/);
	assert.match(clean(deep), /kept/);
	assert.equal(clean("The token is missing. Reset your password"), "The token is missing. Reset your password");
});

test("a plain name=value or name: value, as a log line has it", () => {
	const hides = (text, out) => assert.equal(clean(text), out.replaceAll("*", HIDDEN), text);
	hides("session restored, token=ses_2d66aad4", "session restored, token=*");
	hides("token: ses_2d66 for ada", "token: * for ada");
	hides("password = hunter and more", "password = * and more");
	hides("user.accessToken=q1 page=2", "user.accessToken=* page=2");
	hides("API key: abc, the card number: 4111", "API key: *, the card number: *");
	hides("one-time code: 123456", "one-time code: *");
	hides(`token="a b\\"c" n='1'`, `token="*" n='1'`);
	hides("secret: 'a b' next", "secret: '*' next");
	hides('"token" = "a b", next', '"token" = "*", next');
	hides("saved: token=abc", "saved: token=*");
	hides("(password:x1)", "(password:*");
	hides("token: Bearer abc next", "token: * next");
	hides("sent Authorization: Bearer abc\nnext", "sent Authorization: *\nnext");
	hides('sent {"Authorization":"Bearer abc"} ok', 'sent {"Authorization":"*"} ok');
	hides("auth: Bearer abcdefgh1 ok", "auth: Bearer * ok");
	hides("credentials: { user: ada, password: x1 }", "credentials: { user: ada, password: * }");
	hides("password=[abc]", "password=*");
	hides("#token: abc", "#token: *");
	hides("Reset password: step 2", "Reset password: * 2");
	assert.equal(clean(`{id: 7, token: ${HIDDEN}}`), `{id: 7, token: ${HIDDEN}}`, "what is hidden already is left, and the bracket after it");
	const once = clean('token=abc "secret" = "x" jwt: y');
	assert.equal(clean(once), once, "a second time changes nothing");
});

test("ordinary lines stay as they are", () => {
	for (const line of ["token count=12", "tokens: 420", "max_tokens=4096, tokens=5", "token usage: 5", "Token: missing", "password: required.", "token: undefined, user: ada", '{"token":null,"n":1}', "secret=false", "if (token === saved)", "token == null", "token => use(token)", "password length: 8", "client id: 7", "sessions: 3", "key=ArrowUp", "author: Ada", "12:30:05 GET /a 404", "The token is missing: sign in again", "password:\nname: Ada", "credentials: {}", "secret: ["]) assert.equal(clean(line), line);
});

test("a long text of nothing but names or signs is read in time", () => {
	const from = Date.now();
	for (const piece of ["token=", "token: ", "a", "a ", " ", "token   ", "x:'", "token='", "token=\\", "&a", ";a:", "api ", "=", "token=a&", "token:null,", "a:b=c&d;", "token.a:"]) clean(piece.repeat(Math.ceil(100_000 / piece.length)));
	assert.ok(Date.now() - from < 2_000, `${Date.now() - from} ms`);
});

test("the known values of fields, as they are written in a text, an address and JSON", () => {
	const value = 'pä ss"w/9 long';
	const known = cleaner([value, "4111 1111 1111 1111"]);
	for (const form of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), encodeURIComponent(value).replaceAll("%20", "+"), "4111111111111111", "4111 1111 1111 1111"]) assert.equal(known(`<${form}>`), `<${HIDDEN}>`, form);
	assert.equal(cleaner(["a.*b(c)d+e[f"])("a.*b(c)d+e[f axxb"), `${HIDDEN} axxb`, "a value is no pattern");
	assert.doesNotThrow(() => cleaner(["lone \ud800 half"])("x"));
});

test("a short or a common value does not take the page's words with it", () => {
	const page = "Order 1 of 12: 12345 items, password, 2024";
	assert.equal(cleaner(["1", "12", "2024", "12345", "password", ""])(page), page);
	assert.equal(MIN_VALUE, 6);
	assert.equal(cleaner(["123456"])("code 123456, order 91234567"), `code ${HIDDEN}, order 91234567`, "one of six: as a word of its own");
	assert.equal(cleaner(["hunter22hunter"])("xhunter22hunterx"), `x${HIDDEN}x`, "a long one: anywhere");
});

test("what hides one part leaves no part of another", () => {
	// the field's value is a piece of the token: taken out first, the rest would no longer look like one
	assert.equal(cleaner([GH.slice(4, 20)])(`x ${GH} y`), `x ${HIDDEN} y`);
	assert.equal(clean(clean(`?token=${GH}`)), `?token=${HIDDEN}`);
});

test("a value of `eval`: by its names, its strings, and in JSON", () => {
	const json = JSON.stringify({ user: "Ada", apiKey: "k", list: [{ session_id: 77 }], tokens: 5, token: null, passwords: 2, text: `see ${GH}`, inner: JSON.stringify({ accessToken: "zz" }), line: "token=ab1 for Ada", credentials: { of: { n: 1 } }, [GH]: 1, client_secret: ["a"] });
	const out = JSON.parse(cleanJson(json, clean).replaceAll(/:\[hidden\]/g, `:"${HIDDEN}"`));
	assert.equal(out.user, "Ada");
	assert.equal(out.tokens, 5);
	assert.equal(out.token, null);
	for (const [k, v] of [["apiKey", HIDDEN], ["client_secret", HIDDEN], ["text", `see ${HIDDEN}`], ["inner", `{"accessToken":"${HIDDEN}"}`], ["line", `token=${HIDDEN} for Ada`]]) assert.equal(out[k], v, k);
	assert.equal(out.credentials.of.n, 1, "what stands deeper under a name is looked at by its own");
	assert.equal(out.list[0].session_id, HIDDEN);
	assert.ok(!cleanJson(json, clean).includes(GH));
	assert.equal(cleanJson(`"${GH}`, clean), `"${HIDDEN}`, "what is no JSON is cleaned as text, and no error quotes it");
	const deep = `${"[".repeat(200_000)}"${GH}"${"]".repeat(200_000)}`;
	assert.ok(!cleanJson(deep, clean).includes(GH));
});

test("names by their words", () => {
	for (const yes of ["token", "accessToken", "API_KEY", "x-api-key", "user.password", "sessionId", "card number"]) assert.ok(secretName(yes), yes);
	for (const no of ["key", "tokens", "monkey", "session", "zip code", "secretary"]) assert.ok(!secretName(no), no);
	for (const yes of ["key", "session", "Verification code", "PIN"]) assert.ok(secretField(yes), yes);
	for (const no of ["zip code", "keyboard", "name"]) assert.ok(!secretField(no), no);
});

test("cut by bytes, between letters, and said", () => {
	assert.equal(cutTo("abc", 3), "abc");
	assert.equal(cutTo("aéé", 4), "aé… (cut: 5 bytes in all)");
});

test("a long page is cleaned in good time", () => {
	const text = `${'{"name":"value","quote":"\\"' .repeat(20_000)} ${"a:b=c&d;".repeat(20_000)}`;
	const from = process.cpuUsage().user;
	cleaner(["some long field value"])(text);
	assert.ok(!clean(`${GH} `.repeat(20_000)).includes("ghp"));
	assert.ok((process.cpuUsage().user - from) / 1_000 < 2_000, `${(process.cpuUsage().user - from) / 1_000} ms`);
});

test("an address too long to be kept is not in memory behind the note that stands for it", () => {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc");
	const used = () => (gc(), gc(), process.memoryUsage().heapUsed + process.memoryUsage().external);
	const long = (server, i) => Buffer.from(`http://${server}/${"z".repeat(2e6)}${i}`).toString("latin1");
	const from = used();
	const notes = Array.from({ length: 30 }, (_, i) => keptAddress(long("127.0.0.1:59380", i)));
	assert.equal(notes[0], "http://127.0.0.1:59380/(an-address-of-2000024-characters)");
	assert.ok(used() - from < 10e6, `${used() - from} bytes`);
	assert.equal(keptAddress(`https://${"z".repeat(2e5)}.com/a`), "https://a-name-too-long/(an-address-of-200014-characters)");
	assert.equal(keptAddress("http://127.0.0.1:59380/a"), "http://127.0.0.1:59380/a");
});

test("the page's text on lines of its own: every kind of line break is followed by an indent", () => {
	assert.equal(lined("one"), "one");
	assert.equal(lined("a\nb\r\nc\rd\u2028e\u2029f\u0085g"), "a\n    b\n    c\n    d\n    e\n    f\n    g");
});
