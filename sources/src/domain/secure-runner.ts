// Shared facts about the 보안 실행기 (secure runner): what its attestation must
// say, which hosts its browsers may reach, and the sealed-record format.
export const runnerAudience='https://zipchu.com/secure-runner';
export const runnerAgentHosts=['aiplatform.googleapis.com'];
export const runnerHosts={
 court:['efamily.scourt.go.kr','sso.anyid.go.kr','*.yeskey.or.kr'],
 // *.gov.kr: 정부24 주민등록표 등본 열람 (plus.gov.kr login, www.gov.kr 민원, static/macro), with separate consent.
 auth:['www.applyhome.co.kr','static.applyhome.co.kr','netfunnel.applyhome.co.kr','static.nid.naver.com','*.yeskey.or.kr','*.gov.kr'],
 qualification:['www.applyhome.co.kr','static.applyhome.co.kr','netfunnel.applyhome.co.kr','static.nid.naver.com'],
 applyExtra:['*.yeskey.or.kr'],
};
// Confidential Space PKI root (https://confidentialcomputing.googleapis.com/.well-known/attestation-pki-root),
// SHA-1 fingerprint published in the Confidential Space docs.
export const attestationRootSha1='B9:51:20:74:2C:24:E3:AA:34:04:2E:1C:3B:A3:AA:D2:8B:21:23:21';
export const attestationIssuer='https://confidentialcomputing.googleapis.com';
export const SEAL_PREFIX='zsr1:';
export const sealed=(v:unknown):v is string=>typeof v==='string'&&v.startsWith(SEAL_PREFIX)&&v.length<=1024&&/^zsr1:[A-Za-z0-9+/]+={0,2}$/.test(v);
// What a device seals when it lends its key: owner, version, device and expiry
// travel inside the seal, so database edits cannot redirect or extend it.
export type GrantRecord={t:'grant';k:string;u:string;v:string;d:string;e:string};
export type ProfileRecord={t:'profile';k:string;u:string};
export type Release={digest:string;release:string;publishedAt:string;source:string;keyVersion:string;keyHash:string;note:string};
