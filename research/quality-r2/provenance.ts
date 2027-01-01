// Offline examples only. This module does not grant publishing permissions.
export function example(origin:"native"|"diffusion-premium"|"conventional-upscale"|"outpainted"|"other"){
 const premium=origin==="diffusion-premium";
 return {contract:"NDV-057/2-draft",origin,source:origin==="native"?[2560,1440]:[1280,720],
  target:[2560,1440],scale:origin==="native"?[1,1]:[2,1],expanded:origin==="outpainted",
  profile:premium?"balanced":null,firstGraphSha256:"1".repeat(64),secondGraphSha256:premium?"2".repeat(64):null,
  sourceSha256:"3".repeat(64),resultSha256:origin==="native"?"3".repeat(64):"4".repeat(64),
  cleanedSha256:"5".repeat(64),ownerApproval:null,synthetic:true};
}
