from expansion import expand
import sys
from pathlib import Path
from argparse import Namespace
import os,tempfile,premium,art_review,factory_pack,preview_pack,web_catalog
root=Path(sys.argv[4])
root.mkdir(exist_ok=True)
pack=expand()
start,end=map(int,sys.argv[1:3])
out=root/str(start)
out.mkdir(exist_ok=True)
pack['poses']=pack['poses'][start-1:end]

prints=out/'prints';prints.mkdir(exist_ok=True)
if sys.argv[3]=='maps':
 factory_pack.build(pack,out/'pack')
else:
 args=Namespace(out=prints,mode="layers",material="pearl",light="soft",blender=os.environ['BLENDER'],samples=24,engine='optix',only=None,source=pack)
 with tempfile.TemporaryDirectory(dir=out) as tmp:premium.batch(args,Path(tmp))
 if (out/'pack/manifest.json').exists():
  preview_pack.publish(out/'pack',prints,out/'webp')
  web_catalog.publish_web(out/'pack',out/'webp',out/'release')