# 집츄 보안 실행기 (zipchu secure runner)

[집츄](https://zipchu.com)에 맡긴 금융인증서 정보(주민등록번호·인증서 비밀번호·휴대폰·이름)와 청약홈 로그인 상태는 이 저장소의 코드로 만든 **보안 실행기** 안에서만 풀립니다. 실행기는 Google Cloud **Confidential Space**(AMD SEV 기밀 VM, 운영 이미지: SSH·디버그 불가)에서 돕니다.

이 저장소는 실행 중인 이미지에 들어간 파일을 그대로 공개합니다. 각 태그(`<release>`)는 [공개 기록](https://zipchu.com/security)의 한 줄과 같습니다.

## 무엇이 어디서 풀리나

```
기기(웹앱) ──① 증명 확인──▶ /attestation (Google 서명 PKI 토큰)
          ──② 위임 열쇠를 KMS 공개키로 봉인──▶ 집츄 서버(암호문·봉인만 저장)
집츄 서버 ──③ 요청(데이터만)──▶ 보안 실행기 ──KMS로 봉인 해제(증명된 이미지만)──▶ 이미지 안 브라우저 프로그램이 입력
```

- 봉인 형식 `zsr1:` = RSA-OAEP-SHA256(Cloud KMS `credential-seal`, HSM)로 감싼 JSON `{t,k,u,v,d,e}`. 사용자·버전·기기·만료가 봉인 안에 있어 DB를 고쳐 다른 사람에게 쓰거나 기한을 늘릴 수 없습니다.
- KMS 복호화 권한은 Workload Identity 조건(`swname == CONFIDENTIAL_SPACE`, `STABLE`, 이미지 해시 = 최신 공개 릴리스)으로 이 이미지에만 있고, IAM 거부 정책으로 프로젝트 소유자도 복호화할 수 없습니다.
- 브라우저 프로그램(`build/programs/`)과 허용 호스트(`build/runner.json`)는 이미지에 구워져 있습니다. 서버는 코드를 보낼 수 없습니다.

## 직접 확인하는 법

1. 증명 받기: `curl "https://runner.zipchu.com/attestation?nonce=$(openssl rand -hex 16)"`
   - `token`은 PKI 형식 JWT입니다. `x5c` 체인이 [Confidential Space 루트](https://confidentialcomputing.googleapis.com/.well-known/confidential_space_root.crt)(SHA-1 `B9:51:20:74:2C:24:E3:AA:34:04:2E:1C:3B:A3:AA:D2:8B:21:23:21`)로 이어지는지, `dbgstat == disabled-since-boot`, `eat_nonce`에 보낸 nonce와 `zsr1-key:<공개키 SHA-256>`이 있는지 확인하세요.
   - 기기 쪽 검증 코드(집츄 앱의 iOS·Android 검증이 이 코드를 옮긴 것): [`sources/src/device/runner-attestation.ts`](sources/src/device/runner-attestation.ts)
2. 토큰의 `submods.container.image_digest`가 [공개 기록](https://zipchu.com/security)과 `releases.json`의 최신 해시와 같은지 확인하세요.
3. 이미지를 직접 받아 이 저장소와 비교하세요(익명 읽기 가능):
   ```sh
   docker pull asia-northeast3-docker.pkg.dev/notnormal-zipchu/zipchu/secure-runner@<digest>
   docker create --name zr asia-northeast3-docker.pkg.dev/notnormal-zipchu/zipchu/secure-runner@<digest>
   docker cp zr:/app ./image-app && diff -r ./image-app/build ./build && diff ./image-app/host.mjs ./host.mjs
   ```
   빌드는 바이트 단위로 재현되지 않습니다(기반 이미지·apt·npm). 그래서 해시 재계산 대신 **증명된 이미지 안의 파일**을 이 저장소와 비교하는 방식을 씁니다.

## 여전히 믿어야 하는 것

- 이 코드 자체. 실행기가 바뀌면 공개 기록에 먼저 남기고 정보를 맡긴 사용자에게 앱으로 알립니다.
- Google Cloud 조직 관리자는 거부 정책·KMS 권한을 바꿀 수 있습니다(감사 기록에 남음).
- 정보를 입력하는 웹앱 화면도 집츄가 내려보내는 코드입니다.
- 위임 중에는 집츄 서버가 언제 로그인·신청할지 정합니다. 쓸 때마다 사용 기록과 알림이 남습니다.

## 구성

- `Dockerfile`, `host.mjs`, `Caddyfile`, `chromium-shim/`, `package*.json`, `cloudbuild.yaml` — 이미지 빌드 입력 그대로
- `build/` — 이미지에 들어간 생성물(브라우저 프로그램, 허용 호스트, 신뢰하는 KMS 키·공개키)
- `sources/` — `build/`를 만든 TypeScript 원본과 기기 쪽 증명 검증 코드
- `releases.json` — 공개 기록

라이선스: 확인·감사 목적의 공개입니다(별도 라이선스 없음). 문의: 주식회사 낫노멀컴퍼니.
