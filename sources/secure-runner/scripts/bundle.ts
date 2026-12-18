// Writes secure-runner/build: the browser programs and the fixed host lists,
// taken from the same sources the web app uses, plus the KMS key this release
// trusts. Everything here becomes part of the attested image.
//   KMS_KEY_VERSION=projects/.../cryptoKeyVersions/1 WIP_AUDIENCE=//iam... PUBLIC_KEY_PEM_FILE=key.pem RELEASE=<git sha> npx tsx secure-runner/scripts/bundle.ts
import {mkdir,writeFile,readFile,rm,copyFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {authBrowserProgram} from '../../src/cloud/auth-browser-program';
import {applicationProgram} from '../../src/cloud/application-program';
import {qualificationProgram} from '../../src/cloud/qualification-program';
import {financialAuthDriver} from '../../src/cloud/financial-auth-driver';
import {loginAgent} from '../../src/cloud/login-agent';
import {qualificationReader} from '../../src/cloud/qualification-reader';
import {registryReader} from '../../src/cloud/registry-reader';
import {siteGuides,addressHosts} from '../../src/domain/applications';
import {runnerHosts,runnerAudience,runnerAgentHosts} from '../../src/domain/secure-runner';

const out=new URL('../build/',import.meta.url).pathname;
const src=new URL('../../src/',import.meta.url).pathname;
const need=(name:string)=>{const v=process.env[name];if(!v)throw new Error(name+' is required');return v;};

await rm(out,{recursive:true,force:true});
await mkdir(out+'programs/domain',{recursive:true});await mkdir(out+'programs/cloud',{recursive:true});
const files:Record<string,string>={
 'program-court.mjs':await readFile(new URL('../court.mjs',import.meta.url),'utf8'),
 'court-form.mjs':await readFile(new URL('../court-form.mjs',import.meta.url),'utf8'),
 'program-auth.mjs':authBrowserProgram,'program-apply.mjs':applicationProgram,'program-qualification.mjs':qualificationProgram,
 'financial-driver.mjs':financialAuthDriver,'login-agent.mjs':loginAgent,'qualification-reader.mjs':qualificationReader,'registry-reader.mjs':registryReader,
};
for(const [name,content] of Object.entries(files))await writeFile(out+'programs/'+name,content);
// The image runs node --check on each input, which parses plain JS even for .ts files.
await writeFile(out+'programs/domain/lh-review.ts',stripTypeScriptTypes(await readFile(src+'domain/lh-review.ts','utf8')));
await copyFile(src+'domain/browser-profile.ts',out+'programs/domain/browser-profile.ts');
await copyFile(src+'cloud/browser-profile-files.ts',out+'programs/cloud/browser-profile-files.ts');

const apply=[...new Set([...Object.values(siteGuides).flatMap(g=>g.hosts),...addressHosts,...runnerHosts.applyExtra])];
const runner={
 release:need('RELEASE'),
 audience:runnerAudience,
 kmsKeyVersion:need('KMS_KEY_VERSION'),
 wipAudience:need('WIP_AUDIENCE'),
 publicKeyPem:(await readFile(need('PUBLIC_KEY_PEM_FILE'),'utf8')).trim(),
 agentHosts:runnerAgentHosts,
 hosts:{court:runnerHosts.court,auth:runnerHosts.auth,qualification:runnerHosts.qualification,apply},
};
await writeFile(out+'runner.json',JSON.stringify(runner,null,1));
const digest=createHash('sha256');
for(const name of Object.keys(files).sort())digest.update(name).update(files[name]);
console.log(JSON.stringify({release:runner.release,programs:digest.digest('hex'),hosts:runner.hosts}));
