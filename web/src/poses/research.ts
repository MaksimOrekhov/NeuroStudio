import type {View,Profile} from "./core";
// Each entry describes one tested source map and adapter for one format.
// Experimental use only. No owner approval is implied.
export const trials=[
  ["standing-raised/main",2,"portrait","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["seated-cross/main",3,"portrait","outline","e38da1e6e96a9202217a8a454869d185facf629c17b47146a30eedaf2cc6deb1.png"],
  ["wall-rest/main",3,"portrait","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
  ["elegant-walk/main",2,"portrait","rgb","fd8a3f11cd72301af635c683dfe981190d8d16d78d821db87dc57748582a0de6.png"],
  ["curtain-call/main",1,"portrait","outline","00a9fcdc333c719d5621dfa1f016fa9e33dac16811d6f659ef15d05755f93564.png"],
  ["invitation/main",2,"portrait","outline","9e451fdf1ffe90db8c39fd084fb586b2acb76abb23383fcf2e5e0f6db568360f.png"],
  ["side-saddle/alt-b",2,"landscape","rgb","c3b8b8470a27434d4ff74f78d4258c6089ad258be46e13f31a6c5a9b35d70d35.png"],
  ["rest-stop/main",2,"portrait","outline","e2387f1ba32bc1f14f5fee77fee58f0b9ad18a03e80007fd87ae865cdc214696.png"],
  ["water-music/main",2,"portrait","outline","18f38062e61eb2a504bad9ef1e8b5440c184f9c3fd1d6f25037410ad5db47080.png"],
  ["reaching-out/main",2,"portrait","rgb","f6a829278f687cf6d96c104f20d36f98c9cc1bd4c0c030d63cdbd24b8ac26d15.png"],
  ["siesta/alt-b",2,"landscape","outline","b0586ba32bcbd041b4ed34ab7e2d295c2aba15d15c91c2c3986bc9529abbbc63.png"],
  ["doorway/main",2,"portrait","outline","c66ca0b04850717c23d96644a4ecffd4055b480fec80e76cc126577ca66a48d3.png"],
  ["slow-farewell/main",2,"portrait","rgb","bf4cb784f489f12eeec6580a2064c8c7d3809d27ab8be08194a48e8caf9f3f03.png"],
  ["silent-wish/alt-b",2,"portrait","outline","9c5730b8e1bcec7a6eb697faaf4c216c5b477fc6f5f9079f7e7daa39fcf79de3.png"],
  ["standing-raised/main",2,"mobile","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["seated-cross/main",3,"mobile","outline","e38da1e6e96a9202217a8a454869d185facf629c17b47146a30eedaf2cc6deb1.png"],
  ["wall-rest/main",3,"mobile","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
  ["invitation/main",2,"mobile","outline","9e451fdf1ffe90db8c39fd084fb586b2acb76abb23383fcf2e5e0f6db568360f.png"],
  ["reaching-out/main",2,"mobile","rgb","f6a829278f687cf6d96c104f20d36f98c9cc1bd4c0c030d63cdbd24b8ac26d15.png"],
  ["standing-raised/main",2,"desktop","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["side-recline/main",1,"desktop","outline","b039828d0543056e561a43e111b56a556ecb0030289b661f6a96665a476ee6bd.png"],
  ["wall-rest/main",3,"desktop","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
  ["doorway/main",2,"desktop","outline","c66ca0b04850717c23d96644a4ecffd4055b480fec80e76cc126577ca66a48d3.png"]
] as const;
export function trialMethod(id:string,revision:number,v:View,profile:Profile){
 if(v.geometry!=="Ready")return;
 return trials.find(([key,rev,format,method,file])=>key===id+"/"+v.id&&revision===rev&&profile===format&&v.files[method]===file)?.[3];
}
