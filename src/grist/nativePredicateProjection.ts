// Structural projection of Grist's persisted predicate AST, not an evaluator.
// Extracted from Gia's ACL projection. Native vocabulary: grist-core
// sandbox/grist/predicate_formula.py. Callers own context and name visibility.
export function isNativePredicateName(node: unknown, name: string): boolean {
  return Array.isArray(node) && node.length === 2 && node[0] === "Name" && node[1] === name;
}

export function projectNativePredicateTree(
  parsed: unknown, isKnownName: (name: string) => boolean,
  isKnownAttribute: (base: unknown, field: string) => boolean
): unknown {
  let budget = 128;
  const binary = new Set(["Add", "Sub", "Mult", "Div", "Mod", "Eq", "NotEq",
    "Lt", "LtE", "Gt", "GtE", "Is", "IsNot", "In", "NotIn"]);
  function visit(node: unknown, depth: number): unknown {
    if (--budget < 0 || depth > 12 || !Array.isArray(node)) return ["Unknown"];
    const [kind, base, field] = node;
    if (kind === "Name" && node.length === 2) {
      return typeof base === "string" && isKnownName(base) ? ["Name", base] : ["Redacted"];
    }
    if (kind === "Const" && node.length === 2) return ["Const", ["Redacted"]];
    if (kind === "Attr" && node.length === 3 && typeof field === "string") {
      const known = isKnownAttribute(base, field);
      return ["Attr", visit(base, depth + 1), known ? field : ["Redacted"]];
    }
    if ((kind === "Not" && node.length === 2) || (kind === "Comment" && node.length === 3)) {
      return [kind, visit(base, depth + 1)];
    }
    if ((typeof kind === "string" && binary.has(kind) && node.length === 3) ||
        ((kind === "And" || kind === "Or") && node.length >= 3 && node.length <= 21) ||
        (kind === "List" && node.length <= 21) ||
        (kind === "Call" && node.length >= 2 && node.length <= 21)) {
      return [kind, ...node.slice(1).map(child => visit(child, depth + 1))];
    }
    return ["Unknown"];
  }
  return visit(parsed, 0);
}
