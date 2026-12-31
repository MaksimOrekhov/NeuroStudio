"""Assemble the opt-in v5 catalog. Never rewrite a production v4 asset."""
from pathlib import Path
import sys,hashlib
from factory_pack import verify,atomic
from studio import load,require
from expansion import expand

def assemble(root,dest,tested):
    base=load(dest/"catalog.json")
    source=expand()
    require(len(base["poses"])==12 and base["version"]==4,"original v4 required")
    base["version"]=5
    for start in range(13,41,7):
        folder=root/str(start)
        pack=verify(folder/"pack")
        release=folder/"release"
        group=load(release/"catalog.json")
        for i,(p,item) in enumerate(zip(group["poses"],pack["poses"],strict=True),start):
            expected=source["poses"][i-1]
            require(p["id"]==expected["id"] and item["skeleton"]==expected["skeleton"],"wrong batch")
            p["source"]="NS-094 / MakeHuman"
            p["rights"]=item["rights"]
            p["risks"]=list(dict.fromkeys([*p["risks"],*item["audit"]["warnings"]]))
            for v,ref in zip(p["views"],expected["views"],strict=True):
                require(v["angles"]==ref["angles"] and v["art"]=="experimental" and v["iou"]>.90,"unverified view")
                for name in v["files"].values():
                    require(Path(name).name==name and Path(name).suffix in (".webp",".png"),"invalid file")
                    data=(release/name).read_bytes()
                    require(hashlib.sha256(data).hexdigest()==Path(name).stem,"bad digest")
                    path=dest/name
                    if not path.exists():path.write_bytes(data)
                    require(path.read_bytes()==data,"existing file differs")
                if f"{i}-{v['id']}" in tested:v["anima"]=True
            base["poses"].append(p)
    require(len(set(p["id"] for p in base["poses"]))==40,"duplicate")
    atomic(dest/"candidates.json",base)

if __name__=="__main__":
    assemble(Path(sys.argv[1]),Path(sys.argv[2]),set(sys.argv[3:]))
