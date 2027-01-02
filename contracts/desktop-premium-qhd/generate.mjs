import {createHash} from "node:crypto";
import {writeFile,readdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {crc32} from "node:zlib";
import sharp from "sharp";
import {siteProof} from "../../server/qhdProof.ts";

const sha=value=>createHash("sha256").update(value).digest("hex");
const root=import.meta.dirname;
const save=(name,data)=>writeFile(join(root,name),Buffer.isBuffer(data)?data:JSON.stringify(data,null,2)+"\n");
const clean=async image=>{
  const png=await image.png({compressionLevel:9}).toBuffer();
  const parts=[png.subarray(0,8)];
  for(let i=8;i<png.length;i+=12+png.readUInt32BE(i)){
    if(["IHDR","IDAT","IEND"].includes(png.toString("latin1",i+4,i+8)))
      parts.push(png.subarray(i,i+12+png.readUInt32BE(i)));
  }
  return Buffer.concat(parts);
};

async function pattern(i){
  const rgb=Buffer.alloc(2560*1440*3);
  const a=i?"#162A44":"#391D58",b=i?"#F4B443":"#70D9BE";
  for(let y=0;y<1440;y++){
    const row=rgb.subarray(y*7680,(y+1)*7680);
    row.fill(a.slice(1),"hex");
    if(y>=320&&y<1120)row.fill(b.slice(1),i?3840:960,i?6720:3360,"hex");
  }
  const image=()=>sharp(rgb,{raw:{width:2560,height:1440,channels:3}});
  const qhd=await clean(image());
  const files={};
  for(const [role,width] of Object.entries({qhd:2560,thumb:480,preview:1280,fullHd:1920})){
    const path=i+"-"+role+".png",height=width*9/16;
    const bytes=role==="qhd"?qhd:await clean(sharp(qhd).resize(width,height,{kernel:"lanczos3"}));
    files[role]={path,width,height,bytes:bytes.length,sha256:sha(bytes),format:"png",
      ...(role==="qhd"?{method:"original"}:{method:"lanczos3",sourceSha256:sha(qhd)})};
    await save("valid/media/"+path,bytes);
  }
  if(!i){
    rgb[0]^=1;
    await save("invalid/pixel.png",await clean(image()));
    const data=Buffer.from("tEXtComment\0synthetic-private");
    const chunk=Buffer.alloc(data.length+8);
    chunk.writeUInt32BE(data.length-4);
    data.copy(chunk,4);
    chunk.writeUInt32BE(crc32(data),data.length+4);
    await save("invalid/metadata.png",Buffer.concat([qhd.subarray(0,33),chunk,qhd.subarray(33)]));
  }
  return {qhd,work:{orientation:"desktop",id:93001+i,slug:i?"gold-plane":"green-plane",
    title:i?"Golden Plane":"Green Plane",alt:i?"Gold rectangle on a navy field":"Mint rectangle on a violet field",
    content:"scenery",palette:[a,b],thumb:files.thumb,preview:files.preview,downloads:{qhd:files.qhd,fullHd:files.fullHd}}};
}
const [left,right]=await Promise.all([pattern(0),pattern(1)]);
for(const key of ["native","gentle","balanced","retry","mixed"]){
  const w=structuredClone(left.work);
  if(key!=="native"){
    const profile=key==="gentle"?"gentle":"balanced";
    w.downloads.qhd.method="diffusion-premium";
    // Deliberately synthetic identifiers. No claim of actual diffusion execution.
    w.proof=await siteProof({
      profile,
      base:{width:1280,height:720,sha256:sha("source-"+key),graphSha256:sha("graph-"+key)},
      output:{sha256:sha("result-"+key),graphSha256:sha("refine-"+key)},
      ...(key==="retry"?{retry:{originalSha256:sha("ancestor")}}:{})
    },left.qhd);
  }
  const works=key==="mixed"?[w,right.work]:[w];
  const release={id:"planes",slug:"planes",title:"Colored Planes",cover:works.at(-1).id,members:works.map(x=>x.id)};
  await save("valid/"+key+".json",{version:key==="native"?1:2,orientation:"desktop",release,works});
}

const hashes={};
for(const dir of ["capabilities","schema","valid","invalid"]){
  for(const file of (await readdir(join(root,dir),{recursive:true,withFileTypes:true})).filter(f=>f.isFile())){
    const path=join(file.parentPath,file.name).slice(root.length+1).replaceAll("\\","/");
    hashes[path]=sha(await readFile(join(root,path)));
  }
}
await save("checksums/sha256.json",Object.fromEntries(Object.entries(hashes).sort()));
