// Fixed retrieval. No model, credentials, signing or arbitrary URLs are exposed
// to the worker. The page's own read step runs only under the v2 lookup consent.
export const qualificationProgram=String.raw`
import {chromium as pw} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {decryptProfile,sealBytes} from './domain/browser-profile.ts';
import {restoreProfile,loadSessionCookies} from './cloud/browser-profile-files.ts';
import {createQualificationReader} from './qualification-reader.mjs';
const root=process.env.ZIPCHU_ROOT||'/vercel/sandbox/zipchu-qualification';
const config=JSON.parse(await readFile(root+'/config.json','utf8'));await rm(root+'/config.json');
const key=Buffer.from(config.dataKey,'base64');delete config.dataKey;
const resultKey=config.resultKey?Buffer.from(config.resultKey,'base64'):key;delete config.resultKey;
let context;
try{
 if(config.restore){await restoreProfile(root+'/profile',decryptProfile(await readFile(root+'/restore.enc'),config.userId,key));await rm(root+'/restore.enc');}
 else await mkdir(root+'/profile',{mode:0o700});
 context=await pw.launchPersistentContext(root+'/profile',{executablePath:await chromium.executablePath(),headless:true,args:['--no-sandbox','--disable-blink-features=AutomationControlled','--disable-dev-shm-usage',...(process.env.ZIPCHU_PROXY?['--proxy-server='+process.env.ZIPCHU_PROXY,'--force-webrtc-ip-handling-policy=disable_non_proxied_udp']:[])],viewport:{width:1280,height:900},locale:'ko-KR',timezoneId:'Asia/Seoul',acceptDownloads:false,serviceWorkers:'block'});
 const cookies=await loadSessionCookies(root+'/profile');if(cookies.length)await context.addCookies(cookies);
 const reader=createQualificationReader({context,sources:config.sources,interact:!!config.interact,agent:config.agent??null});
 await context.route('**/*',route=>reader.allows(route.request())?route.continue():route.abort('blockedbyclient'));
 const pages=[];
 for(const source of config.sources)pages.push(await reader.read(source));
 const encrypted=sealBytes(Buffer.from(JSON.stringify({pages})),resultKey,config.binding);
 await writeFile(root+'/result.enc',encrypted,{mode:0o600});
 await writeFile(root+'/status.json','{"status":"completed"}',{mode:0o600});
}catch{await writeFile(root+'/status.json','{"status":"failed"}',{mode:0o600});}
finally{if(context)await context.close().catch(()=>{});await rm(root+'/profile',{recursive:true,force:true});await rm(root+'/restore.enc',{force:true});key.fill(0);resultKey.fill(0);}
`;
