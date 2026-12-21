// What is taken out of a page's words before the model reads them (src/browser/redact.ts). Tokens are put together here, so that this
// file holds none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleaner, cleanJson, cutTo, HIDDEN, MIN_VALUE, secretField, secretName } from "../../dist/browser/redact.js";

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
	assert.equal(clean("/cb?code=xyz&state=1#access_token=q&x=1"), `/cb?code=${HIDDEN}&state=1#${"access_token"}=${HIDDEN}&x=1`);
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
	const json = JSON.stringify({ user: "Ada", apiKey: "k", list: [{ session_id: 77 }], tokens: 5, token: null, passwords: 2, text: `see ${GH}`, inner: JSON.stringify({ accessToken: "zz" }), [GH]: 1, client_secret: ["a"] });
	const out = JSON.parse(cleanJson(json, clean).replaceAll(/:\[hidden\]/g, `:"${HIDDEN}"`));
	assert.equal(out.user, "Ada");
	assert.equal(out.tokens, 5);
	assert.equal(out.token, null);
	for (const [k, v] of [["apiKey", HIDDEN], ["client_secret", HIDDEN], ["text", `see ${HIDDEN}`], ["inner", `{"accessToken":"${HIDDEN}"}`]]) assert.equal(out[k], v, k);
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
