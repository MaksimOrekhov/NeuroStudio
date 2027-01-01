import type {View,Profile} from "./core";
// Each entry describes one tested source map and adapter for one format.
// Experimental use only. No owner approval is implied.
export const trials=[
  ["soft-portrait/main",1,"mobile","rgb","349049f579e41d94b63c404692f0f2acc6f52e243cd6743d5aa3d988bcef6bca.png"],
  ["lounge-elegance/main",1,"desktop","outline","e381e54b597e898c99fec2d9cb1ea79055fdbff56bbc6c749c59528f1612f566.png"],
  ["elegant-contrapposto/main",1,"mobile","rgb","cbdf33f39c430ce347f75afd28f1513801487748795ccc08e9a40c134678dfed.png"],
  ["graceful-seat/main",1,"portrait","outline","19d15ec7f4d98dae57059fd7ffc082a770e3c4644559998fc56c6ceb24f134e8.png"],
  ["quiet-confidence/main",1,"mobile","rgb","fd78391c85118846b674076d2dfa3ee0711ab44453acdf94fbfc3051d9daf367.png"],
  ["relaxed-floor-seat/main",2,"landscape","rgb","cf5183d91820d34b235c3d32fed96de7224c728fe8f20bd66e9f995e8792acd4.png"],
  ["elegant-contrapposto/main",1,"portrait","rgb","cbdf33f39c430ce347f75afd28f1513801487748795ccc08e9a40c134678dfed.png"],
  ["graceful-seat/main",1,"mobile","outline","19d15ec7f4d98dae57059fd7ffc082a770e3c4644559998fc56c6ceb24f134e8.png"],
  ["quiet-confidence/main",1,"portrait","rgb","fd78391c85118846b674076d2dfa3ee0711ab44453acdf94fbfc3051d9daf367.png"],
  ["soft-portrait/main",1,"portrait","rgb","349049f579e41d94b63c404692f0f2acc6f52e243cd6743d5aa3d988bcef6bca.png"],
  ["lounge-elegance/main",1,"landscape","rgb","cddabe2682a971af9130f8a2a8ba263e76b4f256088f2c7fbb2c3d108aec9590.png"],
  ["kneeling-turn/main",2,"mobile","outline","72e72ce65f9ba748a7dba1de137adff31bdc908b6e32494dee1a0a106e645079.png"],
  ["elegant-walk/alt-a",2,"mobile","rgb","fc57594c0caeb3c39ff56533cf3df151ed6c90a4f9da7d03a48580cd6f88811f.png"],
  ["weight-shift/alt-b",2,"mobile","outline","34eea66e516a482c70869f9d043b9c218903834e4dd0ff83a96dee7e7ebb0d3a.png"],
  ["prone-rest/alt-a",1,"desktop","outline","a0be7ca4960700139d5968549746277412b434ae547d25ed79d4f573c2c70b0a.png"],
  ["side-saddle/alt-b",2,"desktop","rgb","c3b8b8470a27434d4ff74f78d4258c6089ad258be46e13f31a6c5a9b35d70d35.png"],
  ["floor-recline/alt-b",1,"desktop","rgb","7bb6c74812756fe80d26e17a5be0a28b0d0c5f320c362f5aff0b335e00fc73b8.png"],
  ["prone-rest/alt-a",1,"landscape","outline","a0be7ca4960700139d5968549746277412b434ae547d25ed79d4f573c2c70b0a.png"],
  ["standing-raised/main",2,"portrait","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["seated-cross/main",3,"portrait","outline","e38da1e6e96a9202217a8a454869d185facf629c17b47146a30eedaf2cc6deb1.png"],
  ["wall-rest/main",3,"portrait","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
  ["elegant-walk/main",2,"portrait","rgb","fd8a3f11cd72301af635c683dfe981190d8d16d78d821db87dc57748582a0de6.png"],
  ["side-saddle/alt-b",2,"landscape","rgb","c3b8b8470a27434d4ff74f78d4258c6089ad258be46e13f31a6c5a9b35d70d35.png"],
  ["silent-wish/alt-b",2,"portrait","outline","9c5730b8e1bcec7a6eb697faaf4c216c5b477fc6f5f9079f7e7daa39fcf79de3.png"],
  ["standing-raised/main",2,"mobile","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["seated-cross/main",3,"mobile","outline","e38da1e6e96a9202217a8a454869d185facf629c17b47146a30eedaf2cc6deb1.png"],
  ["wall-rest/main",3,"mobile","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
  ["standing-raised/main",2,"desktop","outline","dc84459e8dc489ab77e56b31d8b6be6efb0551e5c5b47e7e55ceb3557c845030.png"],
  ["side-recline/main",1,"desktop","outline","b039828d0543056e561a43e111b56a556ecb0030289b661f6a96665a476ee6bd.png"],
  ["wall-rest/main",3,"desktop","outline","da45d3ecacf256621be8bf87d91ee4d1e7836eecfd816df9d5701c3242d9e78c.png"],
] as const;
// Historical locks retain the original adapter without entering the candidate pool.
const formerTrials=[
  ["rest-stop/main",2,"portrait","outline","e2387f1ba32bc1f14f5fee77fee58f0b9ad18a03e80007fd87ae865cdc214696.png"],
  ["curtain-call/main",1,"portrait","outline","00a9fcdc333c719d5621dfa1f016fa9e33dac16811d6f659ef15d05755f93564.png"],
  ["invitation/main",2,"portrait","outline","9e451fdf1ffe90db8c39fd084fb586b2acb76abb23383fcf2e5e0f6db568360f.png"],
  ["water-music/main",2,"portrait","outline","18f38062e61eb2a504bad9ef1e8b5440c184f9c3fd1d6f25037410ad5db47080.png"],
  ["reaching-out/main",2,"portrait","rgb","f6a829278f687cf6d96c104f20d36f98c9cc1bd4c0c030d63cdbd24b8ac26d15.png"],
  ["siesta/alt-b",2,"landscape","outline","b0586ba32bcbd041b4ed34ab7e2d295c2aba15d15c91c2c3986bc9529abbbc63.png"],
  ["doorway/main",2,"portrait","outline","c66ca0b04850717c23d96644a4ecffd4055b480fec80e76cc126577ca66a48d3.png"],
  ["slow-farewell/main",2,"portrait","rgb","bf4cb784f489f12eeec6580a2064c8c7d3809d27ab8be08194a48e8caf9f3f03.png"],
  ["invitation/main",2,"mobile","outline","9e451fdf1ffe90db8c39fd084fb586b2acb76abb23383fcf2e5e0f6db568360f.png"],
  ["reaching-out/main",2,"mobile","rgb","f6a829278f687cf6d96c104f20d36f98c9cc1bd4c0c030d63cdbd24b8ac26d15.png"],
  ["doorway/main",2,"desktop","outline","c66ca0b04850717c23d96644a4ecffd4055b480fec80e76cc126577ca66a48d3.png"]
] as const;
export function trialMethod(id:string,revision:number,v:View,profile:Profile,locked=false){
 if(v.geometry!=="Ready")return;
 const allowed = locked ? [...trials,...formerTrials] : trials;
 return allowed.find(([key,rev,format,method,file])=>key===id+"/"+v.id&&revision===rev&&profile===format&&v.files[method]===file)?.[3];
}
