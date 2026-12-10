// 3D design file formats a digital file's description names (ADR-055: any
// format). Matched as ".ext" in any case, or as an all-caps word, so plain
// English ("step by step") never counts as a format.
const FORMATS: Readonly<Record<string, string>> = {
  stl: "STL",
  obj: "OBJ",
  "3mf": "3MF",
  step: "STEP",
  stp: "STEP",
  iges: "IGES",
  igs: "IGES",
  f3d: "F3D",
  fbx: "FBX",
  blend: "BLEND",
  ply: "PLY",
  amf: "AMF",
  glb: "GLB",
  gltf: "GLTF",
  dxf: "DXF",
  skp: "SKP",
};

const KEYS = Object.keys(FORMATS).join("|");
const DOTTED = new RegExp(String.raw`\.(${KEYS})\b`, "gi");
const UPPER = new RegExp(String.raw`\b(${KEYS.toUpperCase()})\b`, "g");

export function fileFormatsFromDescription(description: string | null | undefined): string[] {
  if (!description) return [];
  const found: { at: number; name: string }[] = [];
  for (const pattern of [DOTTED, UPPER]) {
    for (const match of description.matchAll(pattern)) {
      found.push({ at: match.index ?? 0, name: FORMATS[match[1]!.toLowerCase()]! });
    }
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((item) => item.name))];
}
