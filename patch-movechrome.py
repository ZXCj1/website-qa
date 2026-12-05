# -*- coding: utf-8 -*-
p='scripts/run.js'
s=open(p,encoding='utf-8').read()
start=s.find("const _fs = require('fs');\nconst CHROME = CFG.chrome")
end=s.find("\n\nconst args = process.argv.slice(2);", start)
assert start>0 and end>start
block=s[start:end]
s=s[:start]+s[end:].lstrip()
anchor="const CFG = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));\n"
assert anchor in s
s=s.replace(anchor, anchor+block+"\n", 1)
open(p,'w',encoding='utf-8').write(s)
print('moved CHROME after CFG')
