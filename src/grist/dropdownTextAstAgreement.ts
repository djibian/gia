import { isDeepStrictEqual } from "node:util";
import { dropdownConditionSchema, type DropdownConditionInput } from "./configuredColumns.js";

/**
 * Recognize only the canonical bounded syntax emitted by Gia, not Python.
 * Noncanonical native expressions stay opaque. No evaluation or values escape.
 */
export function dropdownTextAstAgreement(text: string, parsed: unknown):
  "canonical_match" | "canonical_mismatch" | "opaque" {
  if (text.length > 2048) return "opaque";
  let pos = 0;
  const take = (token: string) => {
    if (!text.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  };
  const atom = /choice\.([A-Za-z][A-Za-z0-9_]{0,99})(?: == (?:\$([A-Za-z][A-Za-z0-9_]{0,99})|("(?:[^"\\\r\n]|\\")*"))| in \$([A-Za-z][A-Za-z0-9_]{0,99}))/y;
  const attr = (role: "choice" | "rec", id: string) => ["Attr", ["Name", role], id];
  function leaf(): { input: DropdownConditionInput; ast: unknown } | undefined {
    atom.lastIndex = pos;
    const match = atom.exec(text);
    if (!match) return undefined;
    const [, id, column, literal, list] = match;
    if (!id) return undefined;
    pos = atom.lastIndex;
    const left = attr("choice", id);
    if (list !== undefined) {
      if (id !== "id") return undefined;
      return { input: {kind: "choice_id_in_record_reflist", recordColumnId: list},
        ast: ["In", left, attr("rec", list)] };
    }
    if (column !== undefined) return {input: {kind: "choice_field_equals_record",
      choiceColumnId: id, recordColumnId: column}, ast: ["Eq", left, attr("rec", column)]};
    if (literal === undefined) return undefined;
    let value: unknown;
    try { value = JSON.parse(literal); } catch { return undefined; }
    if (typeof value !== "string" || JSON.stringify(value) !== literal) return undefined;
    return {input: {kind: "choice_field_equals_literal", choiceColumnId: id, value},
      ast: ["Eq", left, ["Const", value]]};
  }
  function term(): { input: unknown; ast: unknown } | undefined {
    const negate = take("not (");
    const result = leaf();
    if (!result || (negate && !take(")"))) return undefined;
    return negate ? {input: {kind: "not", condition: result.input}, ast: ["Not", result.ast]} : result;
  }
  let result: {input: unknown; ast: unknown} | undefined;
  if (take("(")) {
    const first = term();
    if (!first || !take(")")) return "opaque";
    const and = take(" and ");
    if (!and && !take(" or ")) return "opaque";
    const inputs = [first.input], nodes = [first.ast];
    do {
      if (inputs.length >= 8 || !take("(")) return "opaque";
      const child = term();
      if (!child || !take(")")) return "opaque";
      inputs.push(child.input);
      nodes.push(child.ast);
    } while (take(and ? " and " : " or "));
    result = {input: {kind: and ? "all" : "any", conditions: inputs}, ast: [and ? "And" : "Or", ...nodes]};
  } else result = term();
  if (!result || pos !== text.length || !dropdownConditionSchema.safeParse(result.input).success) return "opaque";
  return isDeepStrictEqual(result.ast, parsed) ? "canonical_match" : "canonical_mismatch";
}
