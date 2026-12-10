# 배포 옵션

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Русский](README.ru.md) | [Français](README.fr.md)

[OOMOL Hosted](https://oomol.com/docs/connector-saas/)와
[Self-host](https://oomol.com/docs/openconnector-self-hosting/)는
[README](../README.ko.md)를 참조하세요. 이 페이지는 OpenConnector를 배포할 수 있는 추가 관리형
platform을 정리합니다. 이후에 추가되는 배포 대상도 여기에 기록합니다.

아래 가격은 각 제공자의 공개 요금입니다. 운영 전에 공식 pricing page에서 최신 금액을 확인하세요. 이
platform에서는 OAuth app을 직접 등록해야 합니다. 관리형 OAuth가 필요하면 OOMOL Hosted를 사용하세요.

<table>
  <thead>
    <tr>
      <th align="left" width="22%">플랫폼</th>
      <th align="left">설명</th>
      <th align="center" width="18%">배포</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td valign="middle" align="center">
        <a href="https://www.cloudflare.com/"><img src="../../assets/deployment-options/cloudflare.svg" alt="Cloudflare" width="140"></a>
      </td>
      <td valign="top">
        Cloudflare 계정에서 Workers로 runtime을 실행하고, D1에 상태를 저장하며, R2 또는 Workers KV에
        transit file을 두고, Static Assets로 Web Console을 제공합니다.
        <br><br>
        <strong>장점:</strong> 글로벌 edge network, scale to zero, 넉넉한 무료 한도, R2 egress 요금
        없음. 배포와 OAuth app은 직접 관리합니다.
        <br><br>
        <strong>가격:</strong> Workers Free는 하루 100,000회 요청을 포함합니다. Workers Paid는
        $5/월부터이며 1,000만 회 요청이 포함됩니다. D1과 R2에도 무료 한도가 있습니다.
        <a href="https://developers.cloudflare.com/workers/platform/pricing/">Cloudflare Workers 가격</a>을
        참조하세요.
      </td>
      <td valign="middle" align="center">
        <a href="../cloudflare.md"><strong>배포 가이드</strong></a>
        <br>
        <a href="https://www.youtube.com/watch?v=R0V1ZdCuTgc">빠른 시작 동영상</a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://fly.io"><img src="../../assets/deployment-options/fly-io.svg" alt="Fly.io" width="140"></a>
      </td>
      <td valign="top">
        Fly Machines에서 Node Docker runtime을 실행하고 SQLite를 Fly volume에 유지합니다. 여러
        machine에서는 PostgreSQL을 사용할 수 있습니다. Fly는 TLS, health check, rolling deploy,
        custom domain을 제공합니다.
        <br><br>
        <strong>장점:</strong> 일반적인 Docker host에 가깝고, 영구 volume, 리전 배치, 직관적인
        scaling을 제공합니다.
        <br><br>
        <strong>가격:</strong> 초 단위 사용량 과금입니다. 항상 켜 둔 소형 shared-cpu-1x는 약
        $2/월, 1 GB RAM은 약 $6/월입니다. Volume은 별도입니다.
        <a href="https://fly.io/docs/about/pricing/">Fly.io 가격</a>을 참조하세요.
      </td>
      <td valign="middle" align="center">
        <a href="../fly-io.md"><strong>배포 가이드</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://repocloud.io/"><img src="../../assets/deployment-options/repocloud.svg" alt="RepoCloud" width="140"></a>
      </td>
      <td valign="top">
        마켓플레이스에서 원클릭 배포합니다. RepoCloud가 게시된 Docker image를 실행하고 TLS, custom
        domain, resource tier를 처리합니다. RepoCloud 계정 외에 로컬 Docker나 다른 클라우드 계정은
        필요 없습니다.
        <br><br>
        <strong>장점:</strong> hosted instance를 가장 빠르게 만들 수 있고, 선불 시간 과금이며,
        일시 중지 시 정상 요금의 25%만 청구됩니다.
        <br><br>
        <strong>가격:</strong> Container Apps는 1 GB RAM / 1 vCPU 기준 $3/월부터입니다. 시간 단위
        선불 credit이며 장기 계약은 없습니다.
        <a href="https://repocloud.io/pricing">RepoCloud 가격</a>을 참조하세요.
      </td>
      <td valign="middle" align="center">
        <a href="https://repocloud.io/details/Open%20Connector/"><strong>원클릭 배포</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://nibrun.com/"><img src="../../assets/deployment-options/nibrun.svg" alt="nibrun" width="140"></a>
      </td>
      <td valign="top">
        Linux x64 release binary를 전용 Firecracker microVM에서 실행하며 영구 disk와 HTTPS URL이
        제공됩니다. deploy link가 binary URL, port, 환경 변수를 미리 채우고 폼에서 입력할 secret을
        나열합니다. nibrun 계정 외에 Dockerfile이나 다른 클라우드 계정은 필요 없습니다.
        <br><br>
        <strong>장점:</strong> single binary를 원클릭으로 배포할 수 있고, 처음 몇 개의 app은 무료이며,
        유휴 app은 5분 후 절전되었다가 다음 요청에서 깨어납니다.
        <br><br>
        <strong>가격:</strong> 처음 3개 app은 무료이고 그 이후에는 app당 $1/월입니다. 각 app은 1 vCPU,
        256 MiB RAM, 8 GiB disk를 사용하므로 deploy link는 이 메모리 한도를 지키기 위해
        <code>OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS</code>를 활성화합니다.
        <a href="https://nibrun.com/#pricing">nibrun 가격</a>을 참조하세요.
      </td>
      <td valign="middle" align="center">
        <a href="https://app.nibrun.com/deploy?name=open-connector&amp;binary=https%3A%2F%2Fgithub.com%2Foomol-lab%2Fopen-connector%2Freleases%2Flatest%2Fdownload%2Fopen-connector-linux-x64&amp;port=3000&amp;env=HOST%3D0.0.0.0&amp;env=OOMOL_CONNECT_DATA_DIR%3D%24%7BNIBRUN_DATA_DIR%7D&amp;env=OOMOL_CONNECT_ORIGIN%3Dhttps%3A%2F%2F%24%7BNIBRUN_HOSTNAME%7D&amp;env=OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS%3Dtrue&amp;env=OOMOL_CONNECT_ENCRYPTION_KEY&amp;env=OOMOL_CONNECT_ADMIN_TOKEN&amp;env=OOMOL_CONNECT_RUNTIME_TOKEN"><strong>원클릭 배포</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://nexusai.run/"><img src="../../assets/deployment-options/nexus-ai.svg" alt="NEXUS AI" width="140"></a>
      </td>
      <td valign="top">
        저장소의 <code>docker/Dockerfile</code>을 빌드해 자체 HTTPS URL이 있는 컨테이너로 실행합니다.
        배포 링크는 <code>OOMOL_CONNECT_ORIGIN</code>을 그 URL로 설정하고, 폼에서 admin token을 입력받고,
        encryption key와 runtime token을 생성하므로 Web Console과 모든 API가 처음 시작할 때부터 인증을
        요구합니다. secret은 폼에 입력하거나 서버에서 생성되며 링크에는 절대 포함되지 않습니다.
        <br><br>
        <strong>장점:</strong> 소스에서 원클릭 배포, 하나의 대시보드에서 로그와 재배포 관리, 유료 플랜의 커스텀
        도메인. SQLite 데이터베이스는 컨테이너 안에 있어 재시작 후에는 유지되지만 재빌드 후에는 유지되지
        않습니다. 오래 보관할 데이터는 <code>OOMOL_CONNECT_DATABASE_URL</code>을 PostgreSQL로 설정하고, 첫 시작 전과
        새 마이그레이션이 포함된 재배포 전에 <a href="../configuration.md#runtime-database">PostgreSQL 마이그레이션</a>을
        실행하세요. 저장된 자격 증명은 <code>OOMOL_CONNECT_ENCRYPTION_KEY</code>로 암호화되므로 이 값을 바꾸지 마세요.
        <br><br>
        <strong>가격:</strong> Free 플랜은 공개 HTTPS URL이 있는 활성 배포 1개를 포함하며 신용카드가 필요
        없지만 테스트와 평가 용도로만 쓸 수 있고, 테스트 배포는 자동으로 만료됩니다. Starter는 월 $29로 활성 배포
        2개와 커스텀 도메인, Pro는 월 $149로 5개입니다. 각 앱은 512 MB RAM을 사용합니다.
        <a href="https://nexusai.run/pricing">NEXUS AI 가격</a>을 참고하세요.
      </td>
      <td valign="middle" align="center">
        <a href="https://nexusai.run/deploy?repo=https%3A%2F%2Fgithub.com%2Foomol-lab%2Fopen-connector&amp;dockerfile=docker%2FDockerfile&amp;env=OOMOL_CONNECT_ORIGIN%3D%7Burl%7D&amp;require=OOMOL_CONNECT_ADMIN_TOKEN&amp;generate=OOMOL_CONNECT_ENCRYPTION_KEY&amp;generate=OOMOL_CONNECT_RUNTIME_TOKEN&amp;template=open-connector"><strong>원클릭 배포</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://pethost.dev/"><img src="../../assets/deployment-options/pethost.svg" alt="Pethost" width="140"></a>
      </td>
      <td valign="top">
        게시된 <code>ghcr.io/oomol-lab/open-connector</code> 이미지를 전용 HTTPS 주소로 실행하는 원클릭 템플릿입니다. <code>OOMOL_CONNECT_ORIGIN</code>을 그 주소로 설정하고, admin token을 입력받고, 암호화 키와 runtime token을 생성하므로 Web Console과 모든 API는 첫 시작부터 인증이 필요합니다. SQLite 데이터베이스가 있는 데이터 디렉터리는 볼륨에 있어 재시작과 재배포 후에도 유지됩니다.
        <br><br>
        <strong>장점:</strong> 서버 전체에 월 고정 요금이며, OpenConnector를 다른 앱, 데이터베이스와 같은 서버에서 실행할 수 있습니다. 사용량 과금이 없고 절전 모드도 없습니다. 야간 백업, 로그, 모든 HTTP 요청을 하나의 패널에서 볼 수 있고, MCP 서버로 에이전트가 배포하고 관리할 수 있습니다.
        <br><br>
        <strong>가격:</strong> 2 vCPU, 3 GB 메모리, 30 GB SSD에 월 €9.99부터, 4 vCPU, 6 GB, 60 GB에 월 €17.99이며, 프로젝트는 들어가는 만큼 둘 수 있습니다. OpenConnector는 유휴 상태에서 약 230 MB의 메모리를 사용합니다. <a href="https://pethost.dev/#pricing">Pethost 가격</a>을 참고하세요.
      </td>
      <td valign="middle" align="center">
        <a href="https://pethost.dev/templates/open-connector/"><strong>원클릭 배포</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://zop.dev/"><img src="../../assets/deployment-options/zopday.svg" alt="ZopDay" width="140"></a>
      </td>
      <td valign="top">
        게시된 <code>ghcr.io/oomol-lab/open-connector</code> 이미지를 HTTPS 및 관리 대시보드와 함께 실행합니다.
        최초 시작 전에 공개 URL, 인증 토큰, 암호화 키 및 영구 스토리지를 설정해야 합니다. OAuth 앱 등록은 직접 수행합니다.
        <br><br>
        <strong>장점:</strong> 컨테이너 관리 대시보드와 자체 클라우드에서의 Helm 배포.
        <br><br>
        <strong>가격:</strong>
        <a href="https://zop.dev/zopday#pricing">ZopDay 가격</a>을 참고하세요.
      </td>
      <td valign="middle" align="center">
        <a href="../zopday.md"><strong>배포 가이드 (영어)</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://weeny.cloud/"><img src="../../assets/deployment-options/weeny-cloud.svg" alt="Weeny Cloud" width="140"></a>
      </td>
      <td valign="top"><strong>장점:</strong> 전용 HTTPS와 영구 SQLite 스토리지를 제공하는 자신의 VM에서 OpenConnector를 실행합니다. 배포 템플릿은 Weeny Cloud에서 관리합니다.<br><br>
        <strong>가격:</strong> <a href="https://weeny.cloud/pricing">VM 요금</a>
      </td>
      <td valign="middle" align="center">
        <a href="https://weeny.cloud/deploy/open-connector"><strong>배포</strong></a><br>
        <a href="https://weeny.cloud/recipes/open-connector">설정 가이드</a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://www.prisma.io/"><img src="../../assets/deployment-options/prisma.svg" alt="Prisma" width="140"></a>
      </td>
      <td valign="top">
        Linux x64 릴리스 바이너리를 Prisma Compute 서비스로 실행하고, runtime 상태는 같은 프로젝트의 Prisma Postgres
        데이터베이스에 저장합니다. 배포할 폴더에는 바이너리와 <code>package.json</code>만 둡니다. Prisma CLI가 폴더를
        업로드하면 서비스에 HTTPS URL이 할당됩니다. 영구 디스크가 없으므로 PostgreSQL이 필수이며, 첫 배포 전에 마이그레이션을 실행합니다.
        <br><br>
        <strong>장점:</strong> Dockerfile이나 이미지 레지스트리가 필요 없고, 서비스와 데이터베이스를 하나의 CLI로 관리합니다. 유휴 상태의 서비스는 일시 중지되었다가 다음 요청에서 다시 실행됩니다.
        <br><br>
        <strong>가격:</strong> Compute Free 플랜에는 월 100만 요청, 360 GB-시간 메모리, 4 vCPU-시간이 포함되며 사용량 과금이 없습니다. 유료 플랜은 월 $10부터이며 사용량 요금이 추가됩니다. Prisma Postgres
        사용량은 별도로 계산됩니다. 자세한 내용은
        <a href="https://www.prisma.io/pricing">Prisma 가격</a>을 참조하세요.
      </td>
      <td valign="middle" align="center">
        <a href="../prisma.md"><strong>배포 가이드 (영어)</strong></a>
      </td>
    </tr>
  </tbody>
</table>
