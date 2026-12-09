# Варианты развертывания

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Русский](README.ru.md) | [Français](README.fr.md)

[OOMOL Hosted](https://oomol.com/docs/connector-saas/) и
[self-hosting](https://oomol.com/docs/openconnector-self-hosting/) описаны в
[README](../README.ru.md). На этой странице собраны дополнительные управляемые платформы, на которых
можно развернуть OpenConnector. Новые варианты развертывания будут добавляться сюда.

Цены ниже взяты из публичных тарифов. Перед запуском сверьтесь с официальной страницей pricing.
На этих платформах OAuth apps регистрируете вы сами; управляемый OAuth дает OOMOL Hosted.

<table>
  <thead>
    <tr>
      <th align="left" width="22%">Платформа</th>
      <th align="left">Обзор</th>
      <th align="center" width="18%">Развертывание</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td valign="middle" align="center">
        <a href="https://www.cloudflare.com/"><img src="../../assets/deployment-options/cloudflare.svg" alt="Cloudflare" width="140"></a>
      </td>
      <td valign="top">
        Runtime работает на Workers, состояние хранится в D1, транзитные файлы — в R2 или Workers KV,
        а Web Console отдается через Static Assets в вашем аккаунте Cloudflare.
        <br><br>
        <strong>Преимущества:</strong> глобальная edge-сеть, scale to zero, щедрый бесплатный лимит и
        отсутствие платы за egress у R2. Deployment и OAuth apps вы ведете сами.
        <br><br>
        <strong>Цена:</strong> Workers Free включает 100 000 запросов в день. Workers Paid начинается
        с $5/месяц и включает 10 миллионов запросов. У D1 и R2 тоже есть бесплатные лимиты. См.
        <a href="https://developers.cloudflare.com/workers/platform/pricing/">тарифы Cloudflare Workers</a>.
      </td>
      <td valign="middle" align="center">
        <a href="../cloudflare.md"><strong>Руководство</strong></a>
        <br>
        <a href="https://www.youtube.com/watch?v=R0V1ZdCuTgc">Видео быстрого старта</a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://fly.io"><img src="../../assets/deployment-options/fly-io.svg" alt="Fly.io" width="140"></a>
      </td>
      <td valign="top">
        Node Docker runtime запускается на Fly Machines, SQLite хранится на Fly volume; для нескольких
        машин можно использовать PostgreSQL. Fly дает TLS, health checks, rolling deploys и custom
        domains.
        <br><br>
        <strong>Преимущества:</strong> близко к обычному Docker-хосту, есть постоянные тома,
        размещение по регионам и понятный scaling.
        <br><br>
        <strong>Цена:</strong> compute тарифицируется посекундно. Небольшая постоянно включенная
        машина shared-cpu-1x стоит около $2/месяц; 1 GB RAM — около $6/месяц. Volumes оплачиваются
        отдельно. См. <a href="https://fly.io/docs/about/pricing/">тарифы Fly.io</a>.
      </td>
      <td valign="middle" align="center">
        <a href="../fly-io.md"><strong>Руководство</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://repocloud.io/"><img src="../../assets/deployment-options/repocloud.svg" alt="RepoCloud" width="140"></a>
      </td>
      <td valign="top">
        Развертывание в один клик из marketplace. RepoCloud запускает опубликованный Docker image и
        берет на себя TLS, custom domains и resource tiers. Кроме аккаунта RepoCloud не нужны локальный
        Docker или другие облачные аккаунты.
        <br><br>
        <strong>Преимущества:</strong> самый быстрый путь к hosted instance, почасовая предоплата и
        пауза по 25% от обычного тарифа.
        <br><br>
        <strong>Цена:</strong> Container Apps начинаются с $3/месяц за 1 GB RAM / 1 vCPU. Почасовые
        prepaid credits, без долгосрочного контракта. См.
        <a href="https://repocloud.io/pricing">тарифы RepoCloud</a>.
      </td>
      <td valign="middle" align="center">
        <a href="https://repocloud.io/details/Open%20Connector/"><strong>Развернуть в один клик</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://nibrun.com/"><img src="../../assets/deployment-options/nibrun.svg" alt="nibrun" width="140"></a>
      </td>
      <td valign="top">
        Запускает release binary для Linux x64 в отдельной Firecracker microVM с постоянным диском и
        HTTPS-адресом. Ссылка на развертывание заранее заполняет URL бинарника, port и переменные
        окружения и перечисляет секреты, которые вы вводите в форме. Кроме nibrun не нужны Dockerfile
        или другие облачные аккаунты.
        <br><br>
        <strong>Преимущества:</strong> развертывание одного бинарника в один клик, первые приложения
        бесплатны, а простаивающее приложение засыпает через пять минут и просыпается на следующем
        запросе.
        <br><br>
        <strong>Цена:</strong> первые 3 приложения бесплатны, каждое следующее стоит $1/месяц. Каждое
        приложение получает 1 vCPU, 256 MiB RAM и 8 GiB диска, поэтому ссылка на развертывание
        включает <code>OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS</code>, чтобы уложиться в этот лимит
        памяти. См. <a href="https://nibrun.com/#pricing">тарифы nibrun</a>.
      </td>
      <td valign="middle" align="center">
        <a href="https://app.nibrun.com/deploy?name=open-connector&amp;binary=https%3A%2F%2Fgithub.com%2Foomol-lab%2Fopen-connector%2Freleases%2Flatest%2Fdownload%2Fopen-connector-linux-x64&amp;port=3000&amp;env=HOST%3D0.0.0.0&amp;env=OOMOL_CONNECT_DATA_DIR%3D%24%7BNIBRUN_DATA_DIR%7D&amp;env=OOMOL_CONNECT_ORIGIN%3Dhttps%3A%2F%2F%24%7BNIBRUN_HOSTNAME%7D&amp;env=OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS%3Dtrue&amp;env=OOMOL_CONNECT_ENCRYPTION_KEY&amp;env=OOMOL_CONNECT_ADMIN_TOKEN&amp;env=OOMOL_CONNECT_RUNTIME_TOKEN"><strong>Развернуть в один клик</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://nexusai.run/"><img src="../../assets/deployment-options/nexus-ai.svg" alt="NEXUS AI" width="140"></a>
      </td>
      <td valign="top">
        Собирает <code>docker/Dockerfile</code> репозитория в контейнер с собственным HTTPS URL. Ссылка
        развертывания задает <code>OOMOL_CONNECT_ORIGIN</code> равным этому URL, запрашивает admin token в
        форме и генерирует ключ шифрования и runtime token, поэтому Web Console и все API требуют
        аутентификации с первого запуска. Секреты вводятся в форме или генерируются на сервере и никогда не
        попадают в ссылку.
        <br><br>
        <strong>Преимущества:</strong> развертывание из исходного кода в один клик, логи и повторные
        развертывания в одной панели и собственные домены на платных тарифах. База SQLite хранится в
        контейнере: она переживает перезапуски, но не пересборки. Для долговременных данных задайте
        <code>OOMOL_CONNECT_DATABASE_URL</code> на PostgreSQL, выполняйте
        <a href="../configuration.md#runtime-database">миграции PostgreSQL</a> до первого запуска и перед каждым
        повторным развертыванием с новыми миграциями и не меняйте <code>OOMOL_CONNECT_ENCRYPTION_KEY</code>:
        им зашифрованы сохраненные учетные данные.
        <br><br>
        <strong>Цена:</strong> тариф Free включает 1 активное развертывание с публичным HTTPS URL без
        банковской карты, но предназначен только для тестирования и оценки; тестовые развертывания истекают
        автоматически. Starter стоит $29/месяц за 2 активных развертывания и собственные домены, Pro стоит
        $149/месяц за 5. Каждое приложение получает 512 MB RAM. См.
        <a href="https://nexusai.run/pricing">тарифы NEXUS AI</a>.
      </td>
      <td valign="middle" align="center">
        <a href="https://nexusai.run/deploy?repo=https%3A%2F%2Fgithub.com%2Foomol-lab%2Fopen-connector&amp;dockerfile=docker%2FDockerfile&amp;env=OOMOL_CONNECT_ORIGIN%3D%7Burl%7D&amp;require=OOMOL_CONNECT_ADMIN_TOKEN&amp;generate=OOMOL_CONNECT_ENCRYPTION_KEY&amp;generate=OOMOL_CONNECT_RUNTIME_TOKEN&amp;template=open-connector"><strong>Развернуть в один клик</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://pethost.dev/"><img src="../../assets/deployment-options/pethost.svg" alt="Pethost" width="140"></a>
      </td>
      <td valign="top">
        Шаблон в один клик запускает опубликованный образ
        <code>ghcr.io/oomol-lab/open-connector</code> с собственным HTTPS-адресом. Он задает
        <code>OOMOL_CONNECT_ORIGIN</code> равным этому адресу, запрашивает admin token и генерирует
        ключ шифрования и runtime token, поэтому Web Console и все API требуют аутентификации с
        первого запуска. Каталог данных с базой SQLite лежит на томе, поэтому переживает перезапуски
        и повторные развертывания.
        <br><br>
        <strong>Преимущества:</strong> одна фиксированная цена в месяц за весь сервер, который
        OpenConnector может делить с другими приложениями и базами данных; ничего не тарифицируется
        по использованию и ничего не засыпает. Ночные бэкапы, логи и все HTTP-запросы в одной
        панели, а через MCP-сервер агент может развертывать его и управлять им.
        <br><br>
        <strong>Цена:</strong> от €9.99/месяц за 2 vCPU, 3 GB памяти и 30 GB SSD или €17.99/месяц за
        4 vCPU, 6 GB и 60 GB, проектов сколько поместится. OpenConnector в простое занимает около
        230 MB памяти. См. <a href="https://pethost.dev/ru/#pricing">тарифы Pethost</a>.
      </td>
      <td valign="middle" align="center">
        <a href="https://pethost.dev/templates/open-connector/"><strong>Развернуть в один клик</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://zop.dev/"><img src="../../assets/deployment-options/zopday.svg" alt="ZopDay" width="140"></a>
      </td>
      <td valign="top">
        Запустите опубликованный образ <code>ghcr.io/oomol-lab/open-connector</code> с HTTPS и панелью управления.
        Перед первым запуском настройте публичный URL, токены аутентификации, ключ шифрования и постоянное хранилище.
        OAuth-приложения регистрируются самостоятельно.
        <br><br>
        <strong>Преимущества:</strong> панель управления контейнерами и развертывание через Helm в собственном облаке.
        <br><br>
        <strong>Цена:</strong> см.
        <a href="https://zop.dev/zopday#pricing">тарифы ZopDay</a>.
      </td>
      <td valign="middle" align="center">
        <a href="../zopday.md"><strong>Руководство по развертыванию (англ.)</strong></a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://weeny.cloud/"><img src="../../assets/deployment-options/weeny-cloud.svg" alt="Weeny Cloud" width="140"></a>
      </td>
      <td valign="top"><strong>Преимущества:</strong> Запустите OpenConnector на своей виртуальной машине с приватным HTTPS и постоянным хранилищем SQLite. Шаблон развёртывания поддерживает Weeny Cloud.<br><br>
        <strong>Стоимость:</strong> <a href="https://weeny.cloud/pricing">Стоимость ВМ</a>
      </td>
      <td valign="middle" align="center">
        <a href="https://weeny.cloud/deploy/open-connector"><strong>Развернуть</strong></a><br>
        <a href="https://weeny.cloud/recipes/open-connector">Руководство по настройке</a>
      </td>
    </tr>
    <tr>
      <td valign="middle" align="center">
        <a href="https://www.prisma.io/"><img src="../../assets/deployment-options/prisma.svg" alt="Prisma" width="140"></a>
      </td>
      <td valign="top">
        Запуск релизного бинарного файла для Linux x64 как сервиса Prisma Compute; состояние runtime хранится в базе данных
        Prisma Postgres в том же проекте. В папке для развертывания лежат только бинарный файл и
        <code>package.json</code>; Prisma CLI загружает ее, и сервис получает HTTPS URL. Постоянного диска нет, поэтому
        PostgreSQL обязателен, а миграции выполняются перед первым развертыванием.
        <br><br>
        <strong>Преимущества:</strong> не нужны Dockerfile и реестр образов, сервис и база данных управляются одним CLI, простаивающий сервис приостанавливается и возобновляет работу при следующем запросе.
        <br><br>
        <strong>Цены:</strong> тариф Free для Compute включает 1 миллион запросов, 360 ГБ-часов памяти и 4 vCPU-часа в месяц без оплаты по использованию. Платные тарифы начинаются от $10 в месяц плюс оплата по использованию.
        Использование Prisma Postgres учитывается отдельно. См.
        <a href="https://www.prisma.io/pricing">цены Prisma</a>.
      </td>
      <td valign="middle" align="center">
        <a href="../prisma.md"><strong>Руководство по развертыванию (англ.)</strong></a>
      </td>
    </tr>
  </tbody>
</table>
