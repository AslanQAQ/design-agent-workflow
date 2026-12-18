"""Decode a single generated raster; never changes the input."""
import json
import sys
from PIL import Image
sys.stdout.reconfigure(encoding='utf-8')
with Image.open(sys.argv[1]) as im:
    if im.format not in ('PNG','JPEG') or im.width*im.height>25000000:
        raise ValueError('Unexpected raster type or excessive dimensions')
    im.load()
    if len(sys.argv)>2:
        if im.format!='PNG':raise ValueError('JPEG conversion requires a decoded PNG capture')
        quality=int(sys.argv[3]);ppi=float(sys.argv[4])
        if not 0<=quality<=100 or not 72<=ppi<=600:raise ValueError('Invalid conversion options')
        rgba=im.convert('RGBA');rgb=Image.new('RGB',im.size,'white');rgb.paste(rgba,mask=rgba.getchannel('A'))
        with open(sys.argv[2],'xb') as output:
            options={'quality':quality,'dpi':(ppi,ppi)}
            if im.info.get('icc_profile'):options['icc_profile']=im.info['icc_profile']
            rgb.save(output,format='JPEG',**options)
    print(json.dumps({'format':im.format,'width':im.width,'height':im.height}))
