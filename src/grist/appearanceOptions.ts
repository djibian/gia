import { inspectPresentationKeys, readColumnPresentation, finishPresentationPlan, type PresentationState } from "./presentationOptions.js";

// Native persisted ViewFieldRec keys, not computed CSS or conditional overrides.
export const APPEARANCE_COLORS=["textColor","fillColor","headerTextColor","headerFillColor"] as const;
export const APPEARANCE_FLAGS=["fontBold","fontItalic","fontUnderline","fontStrikethrough",
  "headerFontBold","headerFontItalic","headerFontUnderline","headerFontStrikethrough","wrap"] as const;
export const APPEARANCE_ALIGNMENTS=["left","center","right"] as const;
export type AppearanceUpdate=Partial<Record<typeof APPEARANCE_COLORS[number],string|null|undefined>&
  Record<typeof APPEARANCE_FLAGS[number],boolean|null|undefined>&{alignment:typeof APPEARANCE_ALIGNMENTS[number]|null|undefined}>;
const keys=[...APPEARANCE_COLORS,...APPEARANCE_FLAGS,"alignment"];
function supports(type:unknown):type is string {
  return typeof type==="string"&&(["Any","Text","Numeric","Int","Bool","Date","Choice","ChoiceList"].includes(type)||
    /^(DateTime|Ref|RefList):[A-Za-z0-9_+/-]+$/.test(type));
}
function valid(key:string,value:unknown):boolean {
  if(!keys.includes(key))return false;
  if(value===null)return true;
  if((APPEARANCE_COLORS as readonly string[]).includes(key))return typeof value==="string"&&/^#[0-9A-Fa-f]{6}$/.test(value);
  if((APPEARANCE_FLAGS as readonly string[]).includes(key))return typeof value==="boolean";
  return APPEARANCE_ALIGNMENTS.some(alignment=>alignment===value);
}
export function inspectAppearanceColumn(response:unknown,columnId:string,limit:number) {
  return inspectPresentationKeys(response,columnId,limit,supports,()=>keys,valid,"appearance");
}
export function readAppearanceColumnState(response:unknown,columnId:string,limit:number) {
  return readColumnPresentation(response,columnId,limit,supports,"Base appearance options");
}
export function planAppearanceUpdate(before:PresentationState,update:AppearanceUpdate) {
  if(!supports(before.type)||!update||typeof update!=="object"||Array.isArray(update)||
    !Object.keys(update).length||Object.entries(update).some(([key,value])=>!valid(key,value))) {
    throw new Error("Provide only supported base appearance fields.");
  }
  const options={...before.options};
  for(const [key,value] of Object.entries(update)) {
    if(value===null)delete options[key];else options[key]=value;
  }
  return finishPresentationPlan(before,options);
}
