import {mkdir,readdir,readFile,writeFile,realpath} from 'node:fs/promises';
import {resolve,relative,dirname,sep} from 'node:path';
import {validateProfile,MAX_PROFILE_DATA_BYTES,type BrowserProfile} from '../domain/browser-profile.ts';
const transient=new Set(['Cache','Code Cache','GPUCache','ShaderCache','GrShaderCache','GraphiteDawnCache','DawnGraphiteCache','Crashpad','Crash Reports','BrowserMetrics','SingletonCookie','SingletonLock','SingletonSocket','DevToolsActivePort','chrome_debug.log','History','History-journal','Login Data','Login Data-journal','Web Data','Web Data-journal']);
export async function collectProfile(directory:string):Promise<BrowserProfile>{
 const root=await realpath(directory),files:BrowserProfile['files']=[];let size=0;
 async function walk(path:string){
  for(const item of await readdir(path,{withFileTypes:true})){
   // LevelDB .log files contain live localStorage/IndexedDB records. They are
   // database files, not browser diagnostics, and must survive a VM restart.
   if(transient.has(item.name)||item.isSymbolicLink())continue;
   const location=resolve(path,item.name),name=relative(root,location).split(sep).join('/');
   if(item.isDirectory())await walk(location);
   else if(item.isFile()){
    const bytes=await readFile(location);size+=bytes.length;
    if(size>MAX_PROFILE_DATA_BYTES||files.length>=10000)throw new Error('Browser profile exceeds limit');
    files.push({name,data:bytes.toString('base64')});
   }
  }
 }
 await walk(root);return validateProfile({version:1,files});
}
export async function restoreProfile(directory:string,profile:BrowserProfile){
 validateProfile(profile);
 // Always restore into a fresh directory: pre-existing symlinks are forbidden.
 await mkdir(directory,{mode:0o700});
 for(const file of profile.files){
  const target=resolve(directory,file.name);await mkdir(dirname(target),{recursive:true,mode:0o700});
  await writeFile(target,Buffer.from(file.data,'base64'),{mode:0o600,flag:'wx'});
 }
}

// A VM restart is a continuation of the agent's browser. Explicitly preserve
// session cookies as well as disk stores; their server-side expiry still wins.
export async function saveSessionCookies(directory:string,cookies:unknown){
 const {restorableCookies}=await import('../domain/browser-profile.ts');
 const data=JSON.stringify(restorableCookies(cookies));
 if(Buffer.byteLength(data)>2_000_000)throw new Error('Browser cookies exceed limit');
 await writeFile(resolve(directory,'Zipchu Session Cookies.json'),data,{mode:0o600});
}
export async function loadSessionCookies(directory:string){
 const {restorableCookies}=await import('../domain/browser-profile.ts');
 try{
  const data=await readFile(resolve(directory,'Zipchu Session Cookies.json'));
  if(data.length>2_000_000)throw new Error('Browser cookies exceed limit');
  return restorableCookies(JSON.parse(data.toString()));
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
}
