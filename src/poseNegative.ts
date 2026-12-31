import type {Choice} from "../web/src/poses/core.ts";

// Only reviewed geometry. An extended leg in a recline does not imply a stride.
export const conflicts:Record<string,[string,string]>={
 "elegant-walk/2/main":["one leg forward","Шаг с выносом ноги"],
 "seated-cross/3/main":["crossed legs","Правая нога поверх левой"],
 "side-seat/3/main":["tilted head","Наклон головы при посадке"],
 "elegant-walk/1/main":["one leg forward","Шаг вперёд"],
 "seated-cross/2/main":["crossed legs","Колено поверх другого колена"],
 "side-seat/2/main":["tilted head","Наклон головы при посадке"],
 "graceful-gesture/2/main":["tilted head","Встречный наклон головы"],
 "weight-shift/2/main":["one leg forward","Левая нога вынесена вперёд"]
};
export function adaptNegative(c:Pick<Choice,"pose"|"revision"|"view"|"pack">,original:string,explicit:boolean){
 const rule=c.pack==="studio-pilot" && !explicit && conflicts[[c.pose,c.revision,c.view].join("/")];
 const excluded:{tag:string;reason:string}[]=[];
 const applied=original.split(",").filter(token=>{
  if(!rule||token.trim()!==rule[0])return true;
  excluded.push({tag:rule[0],reason:rule[1]});
  return false;
 }).join(",");
 return {version:"pose-1",original,applied,excluded};
}
