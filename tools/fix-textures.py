import sys
from PIL import Image, ImageDraw
# MW M3 atlas t0: paint over badges/logos
im=Image.open('/tmp/tex_ed21/t0.png').convert('RGBA'); d=ImageDraw.Draw(im)
def fill_from(box, sample):
    c=im.getpixel(sample); d.rectangle(box, fill=c)
fill_from((785,275,1022,335),(780,300))   # M3 badge strip
fill_from((228,525,352,565),(220,545))   # grille M3 badge
fill_from((20,620,360,710),(8,665))      # brembo logo -> caliper red
d.ellipse((862,552,918,588), fill=(140,140,140,255))
im.save('texfix/m3mw_t0.png')
# AE86 paint t6: remove tofu shop text
im=Image.open('/tmp/tex_6c1a/t6.png').convert('RGBA'); d=ImageDraw.Draw(im)
d.rectangle((900,300,1345,372), fill=im.getpixel((880,330)))
im.save('texfix/ae86_t6.png')
# plate: blank it, write original text (texture is mirrored horizontally)
im=Image.open('/tmp/tex_ed21/t4.png').convert('RGBA'); W,H=im.size
p=Image.new('RGBA',(W,H),(228,224,214,255)); d=ImageDraw.Draw(p)
d.rounded_rectangle((2,2,W-3,H-3),radius=8,outline=(90,90,90,255),width=3)
from PIL import ImageFont
try: f=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',52)
except: f=ImageFont.load_default()
d.text((W//2,H//2+4),'APX 01',font=f,fill=(30,30,40,255),anchor='mm')
p.transpose(Image.FLIP_TOP_BOTTOM).save('texfix/m3mw_t4.png')
# AE86 rear panel text and embossed emblem normal map
im=Image.open('/tmp/tex_6c1a/t9.png').convert('RGBA'); W,H=im.size; d=ImageDraw.Draw(im)
d.rectangle((0,int(H*0.62),W,H), fill=im.getpixel((5,H-5)))
im.save('texfix/ae86_t9.png')
im=Image.open('/tmp/tex_6c1a/t10.png').convert('RGBA'); Image.new('RGBA',im.size,(128,128,255,255)).save('texfix/ae86_t10.png')
