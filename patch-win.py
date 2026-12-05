# -*- coding: utf-8 -*-
import io
def patch(path, pairs):
    s=open(path,encoding='utf-8').read(); n=0
    for a,bb in pairs:
        if a in s: s=s.replace(a,bb,1); n+=1
        else: print('MISS', path, a[:40])
    open(path,'w',encoding='utf-8').write(s); print(path,'patched',n)

resolver = """const _fs = require('fs');
const CHROME = CFG.chrome || (process.platform === 'win32'
  ? (['C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe', 'C:\\\\Program Files (x86)\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe', process.env.LOCALAPPDATA + '\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'chrome.exe')
  : process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : (['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => { try { return _fs.existsSync(p); } catch (e) { return false; } }) || 'google-chrome'));
"""

patch('scripts/run.js', [
 ("const { execFile, execFileSync } = require('child_process');", "const { execFile, execFileSync } = require('child_process');\n"+resolver),
 ("    executablePath: CFG.chrome || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',", "    executablePath: CHROME,"),
 ("          '/Users/yanbing/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3'].filter(Boolean);", "          '/Users/yanbing/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3', 'python', 'py'].filter(Boolean);"),
])

patch('scripts/watermark_shots.js', [
 ("const CHROME = CFG.chrome || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';", resolver.replace('const _fs','const _fs2').replace('const CHROME','const CHROME') + "const CHROME_PATH = CHROME;"),
 ("    executablePath: CHROME,", "    executablePath: CHROME_PATH,"),
])
