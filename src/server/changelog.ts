/**
 * "Újdonságok" (what's new) - one entry per deployment, newest first.
 *
 * RULE: every deploy adds an entry here (date, commit of the deployed HEAD,
 * user-facing bullet points in Hungarian). The landing page shows the latest
 * entry and links to /ujdonsagok, which renders the whole list.
 */

export interface ChangelogEntry {
  /** ISO date of the deployment. */
  date: string;
  /** Short git hash of the deployed commit. */
  commit: string;
  title: string;
  items: string[];
}

/** Semantic version of the gateway - bump together with package.json. */
export const APP_VERSION = "1.0.1";

/** The gateway's developer: shown wherever the gateway describes itself (MCP serverInfo, instructions, get-gateway-info, OAuth metadata, web footers). */
export const DEVELOPER = "Botha Levente";

/** Version stamp of the running build: APP_VERSION plus the deployed commit. */
export function buildInfo(): { version: string; commit: string; date: string } {
  const latest = CHANGELOG[0];
  const commit = (process.env.SOURCE_COMMIT || latest?.commit || "dev").replace(/\+$/, "").slice(0, 7);
  return { version: `${APP_VERSION}+${commit}`, commit, date: latest?.date ?? "" };
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: "2026-12-18",
    commit: "d46ba19",
    title: "Saját Outlook-névjegyek az AI-ból",
    items: [
      "Új: az AI látja a saját, Outlookban mentett névjegyeidet (azt a névjegyzéket, ami a telefonodra is szinkronizálódik) — eddig csak a céges címtárban tudott keresni.",
      "Keresés névre, becenévre, cégre, e-mail-címre vagy telefonszámra, ékezet nélkül is („kovacs evelin” megtalálja Kovács Evelint).",
      "Így eldönthető, hogy valaki tényleg el van-e mentve nálad névjegyként, vagy csak kollégaként szerepel a címtárban.",
      "Csak olvasás: névjegyet létrehozni, módosítani vagy törölni az AI nem tud.",
    ],
  },
  {
    date: "2026-12-10",
    commit: "114218b",
    title: "Fájlszerver az AI-ból",
    items: [
      "Új: a belső fájlszerver (\\\\nfs …) elérhető az AI-nak, ugyanazon a WebDAV-on, amit a ProjectFlow használ: mappák böngészése, keresés fájlnévre, fájlok olvasása (PDF, Word, Excel szövegként).",
      "Írás megerősítéssel: új fájl feltöltése, felülírás csak akkor, ha közben más nem módosította, új mappa. Törlés, áthelyezés, átnevezés nincs.",
      "A kezdőoldalon a saját Windows-belépésedet kell egyszer összekötni: mindenki csak azt látja és írja, amihez a fájlszerveren joga van. A jelszót titkosítva tároljuk, az AI nem látja.",
      "A gateway fejlesztőjeként Botha Levente szerepel a csatolt MCP-adatokban és az oldalak láblécében.",
    ],
  },
  {
    date: "2026-12-07",
    commit: "c526339",
    title: "Megújult bejelentkező oldal",
    items: [
      "A kezdőoldal és az admin felület bejelentkezése új, egységes kinézetet kapott: ikon, köszöntés, kártya, „Bejelentkezés Microsoft fiókkal” gomb.",
      "Admin: a hibás admin kulcsot a felület azonnal jelzi, és nem menti el.",
    ],
  },
  {
    date: "2026-11-12",
    commit: "320204c",
    title: "Vectory: cikktörzs-lekérdezés",
    items: [
      "Új vectory-product-catalog eszköz: az élő cikkek cikkszámmal, névvel, mennyiségi egységgel, háromféle aktuális árral (VB, nagyker, kisker), nettó súllyal, hatóanyaggal, statisztikai besorolással, márkával és almárkával, termékminőséggel és Food / Non Food jelöléssel. Névszavakra, cikkszám elejére és márkára szűrhető, szűrés nélkül a teljes cikktörzs lapozható.",
    ],
  },
  {
    date: "2026-11-05",
    commit: "e463094",
    title: "Admin: pontosabb SQL-kapcsolatteszt",
    items: [
      "Az admin felület „SQL kapcsolat tesztelése” gombja mostantól az űrlapba beírt adatokat próbálja ki, nem a korábban mentetteket, és a hibaüzenetben kiírja a tesztelt felhasználót. Az új adatok továbbra is csak Mentés után lépnek életbe.",
      "A teszt figyelmeztet, ha a megadott SQL-felhasználó nem csak olvasó (például sysadmin, db_owner vagy db_datawriter).",
      "A böngésző jelszókezelője már a felhasználónév- és azonosító-mezőket sem tölti ki magától az admin beállításoknál.",
    ],
  },
  {
    date: "2026-10-28",
    commit: "d972ea3",
    title: "Szervezeti Teams-átiratok admin-engedéllyel",
    items: [
      "Új, admin által adható jog: Admin → Felhasználók → Jogosultság → Szervezeti Teams-átiratok. Akinek megadják, az AI-n keresztül bármely kolléga által szervezett Teams-meeting átiratát elérheti: szervező és időszak szerinti lista, keresés meghívó-link alapján, és a teljes átirat szövege.",
      "Ezek a toolok - a gateway többi részével ellentétben - nem a saját jogosultságoddal, hanem a gateway alkalmazás-engedélyével futnak. Ezért csak külön engedéllyel érhetők el, és minden hívás naplózva van a meeting szervezőjével együtt.",
      "Bekapcsolásához a Microsoft 365-ben alkalmazás-engedélyek és egy Teams hozzáférési szabály kell (a README-ben leírva). Az admin felület Kapcsolat tesztelése gombja megmutatja, mi hiányzik.",
    ],
  },
  {
    date: "2026-10-26",
    commit: "ef776d0",
    title: "Vectory-hozzáférés admin-engedéllyel, védett titkok az admin felületen",
    items: [
      "A Vectory-adatokat (ügyfél, számla, forgalom, ad-hoc SELECT) mostantól csak az éri el, akinek egy admin külön engedélyt ad: Admin → Felhasználók → Jogosultság → Vectory-adatok. Az engedéllyel minden Vectory tool elérhető, a felhasználó többi jogosultságától függetlenül. Az engedély megadása és visszavonása az auditnaplóba kerül.",
      "Fontos: a frissítés után senkinek nincs Vectory-hozzáférése, amíg egy admin meg nem adja.",
      "Javítás: a böngésző jelszókezelője nem tudja többé csendben felülírni a mentett titkokat (Entra client secret, Salesforce, TT, SQL jelszó) a Beállítások mentésekor. Ez okozhatta a sikertelen Microsoft-bejelentkezést és a Vectory SQL-kapcsolat hibáját.",
      "A Beállítások mentése is az auditnaplóba kerül (admin:save-settings), azzal együtt, hogy melyik titok lett újraírva (értékek nélkül).",
    ],
  },
  {
    date: "2026-10-21",
    commit: "fe53946",
    title: "Vezető és közvetlen beosztottak a címtárból",
    items: [
      "Új tool a users toolsetben: get-user-manager - egy felhasználó közvetlen vezetője, ahogy az Entra címtárban be van állítva (név, beosztás, osztály, e-mail). Ha nincs vezető megadva, a tool ezt jelzi.",
      "Új tool: list-direct-reports - egy felhasználó közvetlen beosztottjai (akiknek ő a vezetője a címtárban), lapozva. Az AI ebből tudja, kinek ki a vezetője, például hogy egy levélíró a te beosztottad-e.",
      "Csak olvasás, a User.Read.All jogosultsággal, amit a get-user is használ.",
    ],
  },
  {
    date: "2026-10-19",
    commit: "994a6f2",
    title: "IMAP-postafiókok csatolása, naptáresemény törlése",
    items: [
      "Új: külső IMAP-postafiókok (tárhelyszolgáltató, Gmail alkalmazásjelszóval stb.) csatolása a kezdőoldalon, az IMAP-postafiókok csempén. Mindenki a saját fiókjait csatolja, akár többet is; mentés előtt a gateway kipróbálja a bejelentkezést, a jelszót titkosítva tárolja, és az AI soha nem látja.",
      "Új imap toolset: mappák, levelek listázása és keresése (feladó, címzett, tárgy, szöveg, dátum, olvasatlan), levél és mellékletek olvasása tartalomkinyeréssel. Olvasáskor semmit nem jelöl olvasottnak. Az imap-write toolset (mark-imap-mail-read) csak az olvasottság jelzőjét állítja: küldés, áthelyezés, törlés nincs.",
      "Új, alapból kikapcsolt calendar-delete toolset egyetlen toollal (delete-calendar-event): egy naptáresemény törlése a saját naptáradból. Csak akkor él, ha az admin a toolset-listában kifejezetten bepipálja, és minden törléshez külön jóváhagyás (confirm=true) kell.",
      "Ha te vagy a szervező és vannak résztvevők, a tool lemondja a meetinget: a résztvevők lemondó értesítést kapnak (opcionális üzenettel), így nem marad bent a naptárukban. Résztvevők nélküli saját esemény egyszerűen törlődik (a Törölt elemek közé kerül, Outlookból visszaállítható).",
      "Meghívottként nem töröl: a szervező erről nem értesülne, ezért ilyenkor a meghívó elutasítását ajánlja (respond-to-calendar-event). Kivétel, ha a szervező már lemondta az eseményt. Ismétlődő eseménynél egy előfordulás vagy a teljes sorozat is törölhető. A törölt esemény adatai (tárgy, időpont, résztvevők) az auditnaplóba kerülnek.",
    ],
  },
  {
    date: "2026-10-16",
    commit: "a8c9aed",
    title: "Levél olvasottnak jelölése",
    items: [
      "Új író tool (mail-write toolset): a mark-mail-read egy levelet olvasottnak (vagy isRead=false esetén olvasatlannak) jelöl a saját postafiókodban. Csak az olvasottság jelzőjét állítja: nem küld, nem helyez át és nem töröl semmit; az auditnapló rögzíti.",
      "Muki ezzel jelöli olvasottnak a levelet, amikor a Mai tervben a Feladat gombbal feladatot készítesz belőle a Feladatkezelőben.",
    ],
  },
  {
    date: "2026-10-08",
    commit: "e3f6c36",
    title: "Entra-csoportok tulajdonosokkal; csatolmány a levelekben; TT és Vectory külön",
    items: [
      "Új címtár-toolok (users toolset): a list-groups a szervezet összes Entra (AD) csoportját listázza – Teams, M365-csoport, biztonsági csoport, levelezésre képes biztonsági csoport, terjesztési lista – a tulajdonosaikkal együtt, típus szerinti szűréssel és a tulajdonos nélküli csoportok számával. A get-group egy csoport adatait és tulajdonosait adja, a list-group-owners a teljes tulajdonoslistát (20 fölött is), a list-group-members a közvetlen tagokat.",
      "Levélküldés és piszkozat csatolmánnyal: a create-draft-email, send-mail, create-shared-mailbox-draft és send-shared-mailbox-mail új attachments mezője OneDrive- vagy SharePoint-fájlt (itemId, driveId), az AI által írt szöveges fájlt (például CSV, ékezethelyesen Excelhez) vagy base64 tartalmat fogad. A fájlt a gateway tölti le a te jogosultságoddal; a nagy fájlok darabolva töltődnek fel, üzenetenként legfeljebb 25 MB.",
      "Az auditnapló a levél csatolmányainak nevét is rögzíti.",
      "A TT (terméktámogatási rendszerünk, ügyféladatai részben a Vectoryból) saját tt toolsetet kapott; a vectory név mostantól magát az ERP-t jelenti (a korábbi vectory-sql, csak olvasó replika-lekérdezések). A meglévő beállítások és felhasználói jogosultságok induláskor automatikusan átíródnak az új nevekre; a portálon két külön kártya jelenik meg.",
    ],
  },
  {
    date: "2026-09-28",
    commit: "a82bfce",
    title: "Kilépési riport: csoportnevek, Teams és tömörebb válasz",
    items: [
      "Javítás a get-user-access-report toolban: az első éles futáson minden csoport név nélküli terjesztési listaként jelent meg, ezért a Teams-tagság és a csoportokhoz tartozó SharePoint-oldalak kimaradtak. A csoportok és a címtárszerepek mostantól típusos lekérdezéssel jönnek, névvel, csoporttípussal (Team, M365-csoport, biztonsági csoport, terjesztési lista) és tulajdonos/tag szereppel.",
      "Ha a csoportok neve és típusa üresen jön vissza, a riport ezt „unknown” típussal és külön megjegyzéssel jelzi: a gateway Entra-alkalmazásához a GroupMember.Read.All (vagy Group.Read.All) delegált jogosultság admin-hozzájárulása kell, enélkül a Teams-tagság és a csoportokhoz kötött oldalak nem oldhatók fel.",
      "A válasz tömörebb: a hosszú listák (csoportok, jogosultságok, megosztások) alapból 60 sorig jönnek vissza, a darabszámok mindig teljesek, a csonkolást a stats.truncated jelzi; a maxListItems paraméterrel növelhető. Az első futás válasza 100 ezer karakter felett volt, ami a kliensek korlátját túllépte.",
    ],
  },
  {
    date: "2026-09-18",
    commit: "7676b6b",
    title: "Vectory SQL: közvetlen, csak olvasó lekérdezések a replikán",
    items: [
      "Új, opcionális vectory-sql toolset a Vectory replika (meditrade) és az alphavet adatbázis közvetlen, csak olvasó eléréséhez: vectory-find-customer (név, adószám, VEVOKOD vagy telefonszám-végződés alapján), vectory-customer (ügyfélkártya kontaktokkal, licencszámmal, képviselőkkel), vectory-invoices (számlák sztornó-státusszal, fizetettséggel, dátumszűréssel), vectory-invoice-items (tételek árréssel, szoftver-kategóriával), vectory-customer-software (szoftver-előfizetések, lefedettség vége kategóriánként), vectory-customer-turnover (forgalom és ügyfélszint), vectory-invoice-payment (befizetés dátuma), vectory-product-search (termékek listaárral), ap2-invoices és ap2-invoice-items (AlphaVet-számlák, szállítólevél-tételek), valamint vectory-sql-query egyetlen, ellenőrzött szabad SELECT-hez.",
      "Az ügyfélkulcs mindenhol a TT vectorykod: a meditrade-ben UGYFEL.VEVOKOD (nem az UGYFELKOD), az alphavet-ben UGYFEL.UGYFELKOD; a lekérdezések a leírás szerint az UGYFEL táblán keresztül joinolnak.",
      "Csak olvasás, két rétegben: a gateway minden lekérdezést ellenőriz (egyetlen SELECT/WITH, tiltott módosító és végrehajtó kulcsszavak, sorlimit, 180 mp időkorlát, paraméterezés), a védelem alapja pedig a csak olvasó SQL-felhasználó — a TT sysdba loginját nem szabad megadni.",
      "Beállítás az admin felületen (szerver, port, adatbázis, felhasználó, jelszó, Encrypt) kapcsolatteszttel, vagy env: VECTORY_SQL_SERVER, VECTORY_SQL_USER, VECTORY_SQL_PASSWORD. A vectory-sql toolset a felhasználói jogosultságokkal név szerint kiosztható; minden hívás a hívó nevével kerül az auditnaplóba.",
    ],
  },
  {
    date: "2026-09-18",
    commit: "7215f7c",
    title: "Új platform: Vectory / AP2 a TT MCP-szerveren keresztül",
    items: [
      "Új, opcionális vectory toolset: a TT MCP-szerver (tt.dokiforvet.hu) tooljai a gatewayen keresztül is elérhetők — ügyfélkeresés név, település, Vectory-kód, adószám, e-mail vagy telefon alapján, teljes ügyfélkép egy hívással, Vectory-számlák és tételek sztornó-státusszal, termékek, AP2 (AlphaVet) számlák és tételek, Alphaportal ticketek és kommentek, befizetések, lejáró fordulónapok, licenc-audit, ügyfélstatisztika, csapatjegyzetek. A toolok tt- előtaggal jelennek meg (pl. tt-ugyfel-kereses); a menet mindig ügyfélkereséssel kezdődik, a kapott clinicId-vel jönnek a többiek.",
      "Csak olvasás: a gateway nem nyúl a Vectory (meditrade) és az alphavet adatbázishoz, mindent a TT MCP lekérdező tooljain keresztül kér; írás nincs.",
      "Beállítás az admin felületen (TT MCP URL és API-kulcs, kapcsolatteszt); a toollista a TT-ről töltődik be induláskor és mentéskor, így követi, amit a TT közzétesz. A TT-elérés közös kulccsal történik, nem személyes jogosultság, ezért a vectory toolsetet a Felhasználók fülön érdemes név szerint kiosztani; minden hívás a hívó nevével kerül az auditnaplóba.",
      "A kezdőoldalon új Vectory / AP2 csempe és a „Mihez fér hozzá az AI” blokkban külön platform-szakasz; a get-gateway-info és a generált bemutatkozó szöveg is mutatja a toolsetet.",
    ],
  },
  {
    date: "2026-09-18",
    commit: "d64b722",
    title: "Felhasználói hozzáférési (kilépési) riport",
    items: [
      "Új tool: get-user-access-report. Egy felhasználóhoz (UPN vagy azonosító) összegyűjti: címtárszerepek, csoport- és Teams-tagságok (közvetlen vagy örökölt, tulajdonos vagy tag), a csoportokhoz tartozó SharePoint-oldalak, majd a hívó által látható SharePoint-oldalakon végigmegy a dokumentumtárakon és mappákon, és minden megosztott elemnél megnézi, hogy a felhasználó közvetlenül, csoporton keresztül vagy szervezeti/anonim linkkel fér-e hozzá, jelölve, hogy a jog örökölt vagy közvetlen.",
      "A riport tartalmazza a felhasználó saját OneDrive-járól másokkal megosztott elemeket, és — ahol a Graph engedi — a vele megosztott elemeket (sharedWithMe, Insights). Minden futás a hívó saját jogosultságával történik: csak az általa olvasható oldalak kerülnek átvizsgálásra.",
      "Korlátok a riportban jelölve: a klasszikus SharePoint-oldalcsoportok (Owners/Members/Visitors) tagságát a Graph delegált jogosultsággal nem adja ki, ezek „feloldatlan oldalcsoport” listában jelennek meg; csak a megosztási rekorddal rendelkező elemek kerülnek jogosultság-ellenőrzésre; a futás siteSearch, maxSites, maxItemsPerDrive és maxDepth paraméterekkel szűkíthető, a statisztika és a csonkolás jelzi, mi maradt ki.",
      "Nem kell új Entra-jogosultság: a meglévő Directory.Read.All, Sites.Read.All, Files.Read.All és Team.ReadBasic.All scope-okkal fut.",
    ],
  },
  {
    date: "2026-09-14",
    commit: "80a3345",
    title: "Verzió 1.0.1 — frissítés-észlelési teszt",
    items: [
      "A gateway verziója 1.0.0-ról 1.0.1-re emelkedett. Ez egy szándékos, funkció nélküli kiadás: azt teszteljük vele, hogy az AI-kliensek (ChatGPT, Claude) észreveszik-e a gateway frissítését a generált bemutatkozó szöveg, a get-gateway-info tool és a verziójel alapján.",
      "Ha az AI-tól megkérdezed, milyen verzió fut a gatewayen, a helyes válasz: 1.0.1, a legfrissebb commit hash-ével, dátum 2026-09-14.",
      "A verzió mostantól egyetlen helyen (APP_VERSION) van megadva, a kezdőoldal lábléce, a /healthz és az MCP-szerver neve is innen veszi.",
    ],
  },
  {
    date: "2026-09-14",
    commit: "69714a1",
    title: "Felhasználónkénti jogosultságok az admin felületen",
    items: [
      "Az admin felület Felhasználók fülén minden felhasználóhoz külön beállítható, mely toolseteket használhatja az AI a nevében (a gateway-szintű kapcsolókon belül), tiltható nála minden írás (csak olvasás), vagy letiltható az MCP-hozzáférése teljesen. A táblázat mutatja az egyéni vagy alapértelmezett profilt és a ténylegesen elérhető toolok számát.",
      "Új beállítás: alapértelmezett felhasználói jogosultság. Erre esik vissza mindenki, akinek nincs egyéni profilja — így beállítható például, hogy új belépők alapból csak olvasni tudjanak, és írási jogot csak név szerint kapjon valaki.",
      "A szűkítés az MCP-szerver tool-listájában, a bemutatkozó szövegében, a get-gateway-info válaszában és a kezdőoldal „Mihez fér hozzá az AI” blokkjában is megjelenik, a kezdőoldalon egy sor jelzi, ha egyéni vagy szűkített profil vonatkozik rád. Letiltott felhasználó MCP-hívásait a gateway 403-mal, magyar hibaüzenettel utasítja el; a portál és az admin felület elérhető marad.",
      "A jogosultság-változás a következő MCP-hívástól él, de a kliens által cache-elt tool-lista miatt az AI-nak újra kell kötnie a connectort, hogy az új listát lássa.",
    ],
  },
  {
    date: "2026-09-14",
    commit: "0f5c6f3",
    title: "Az AI könnyebben észreveszi a frissítéseket",
    items: [
      "Az MCP-szerver bemutatkozó szövege (instructions) mostantól a ténylegesen engedélyezett toolkészletekből és a legfrissebb Újdonságok-bejegyzésből generálódik, így minden új beszélgetés elején pontosan azt látja az AI, ami a gatewayen éppen elérhető, és mi változott legutóbb. Eddig ez kézzel írt szöveg volt, ami el tudott csúszni a valóságtól.",
      "Új tool: get-gateway-info. Visszaadja a build-verziót, az engedélyezett toolkészleteket és toolokat, a Salesforce-összekötés állapotát és az utolsó Újdonságok-bejegyzéseket. Az AI-nak szóló útmutatás szerint ezt hívja először, ha frissítést említesz, vagy egy képesség hiányozni látszik — és ha olyan toolt lát a listában, ami neki nincs, jelzi, hogy újra kell kötni a connectort.",
      "A szerver verziója a build commitját is tartalmazza (pl. 1.0.0+abc1234), ez a kliensek connector-adatlapján és a /healthz végponton is látszik, így ránézésre eldönthető, hogy a kliens a friss gatewayt látja-e.",
      "Emlékeztető: ha új tool kerül a gatewaybe, a ChatGPT-ben a connectort újra kell kötni (Disconnect, majd Connect), a claude.ai új beszélgetésnél frissít, a Claude Code-ban a /mcp parancsban kell újracsatlakozni.",
    ],
  },
  {
    date: "2026-09-11",
    commit: "239df52",
    title: "Salesforce: törlés külön, kikapcsolt toolsetben",
    items: [
      "A Salesforce saját hosted MCP-szervere (2026 áprilisa óta GA) az írást három külön szerverre bontja: olvasás, létrehozás/módosítás (SObject Mutations) és törlés (SObject Deletes). A gateway ugyanezt a felosztást követi: a meglévő salesforce-write toolset mellett új salesforce-delete toolset egyetlen toollal (delete-salesforce-record).",
      "A törlés alapból ki van kapcsolva, és csak akkor él, ha az admin a toolset-listában kifejezetten bepipálja. A rekord a Salesforce Lomtárba kerül, onnan 15 napig visszaállítható; a gateway törlés előtt lekérdezi a rekord nevét, hogy az AI pontosan meg tudja nevezni, mit töröl, és a név az auditnaplóba is bekerül. Minden törlés rekordonként külön jóváhagyáshoz kötött.",
      "Admin felület: a salesforce-write és a salesforce-delete toolset mostantól megjelenik a toolset-listában, így külön ki-be kapcsolható (eddig a Salesforce-írás hiányzott a listából).",
      "A kezdőoldal, az MCP-szerver leírása és a dokumentáció jelzi, ha a törlés engedélyezve van.",
    ],
  },
  {
    date: "2026-09-09",
    commit: "3125d95",
    title: "Megújult kezdőoldal",
    items: [
      "Új kinézet: fejléc a navigációval, platform-csempék (Microsoft 365, Salesforce) a bekötés állapotával, a hozzáférés-leírásban az olvasás és az írás egymás mellett, a kliens-útmutatók (ChatGPT, Claude, Claude Code) és a hibaelhárítás összecsukható szakaszokban.",
      "Bejelentkezés nélkül a kezdőoldal csak a bejelentkezés gombot mutatja; a részletek (mihez fér hozzá az AI, MCP URL, kliensbeállítás, újdonságok) kizárólag bejelentkezés után látszanak.",
      "Az Admin menüpont csak gateway-adminoknak jelenik meg; az admin felületről és az Újdonságok oldalról vissza lehet lépni a kezdőoldalra.",
    ],
  },
  {
    date: "2026-09-09",
    commit: "2e98dbb",
    title: "Kezdőoldal: platformonként mit ér el az AI",
    items: [
      "A kezdőoldal „Mihez fér hozzá az AI” blokkja platformonként bontva mutatja a bekötött rendszereket. Jelenleg két platform van: Microsoft 365 (Outlook, naptár, Teams, meetingek, OneDrive, SharePoint, OneNote, Loop, címtár, keresés) és Salesforce (standard és egyedi objektumok, SOQL/SOSL, ügyfél-áttekintés, riportok).",
      "Minden platformnál külön látszik a hozzáférés módja (a Microsoft-fiókoddal, illetve a saját Salesforce-fiókod összekötésével), az olvasási kör és az írási kör — az írás mindenhol csak a te külön jóváhagyásoddal fut, és a Salesforce-ban a te neveden jelenik meg.",
      "A leírás a ténylegesen engedélyezett toolkészletekből áll össze: ha az admin felületen egy toolkészletet kikapcsolsz, vagy a gateway csak-olvasó módban fut, a kezdőoldal ezt azonnal tükrözi.",
      "Következő tervezett platformcsalád: online hirdetési rendszerek (Meta Ads, Google Ads, TikTok Ads, LinkedIn Ads, Microsoft Advertising) — a technikai felmérés elkészült, a fejlesztés még nem indult el.",
    ],
  },
  {
    date: "2026-09-09",
    commit: "8933524",
    title: "Új név: AV MCP Gateway",
    items: [
      "A szolgáltatás neve mostantól AV MCP Gateway (korábban Microsoft 365 Reporting MCP Gateway), mert már nem csak a Microsoft 365-öt, hanem a Salesforce-ot is kiszolgálja, és további rendszerek bekötése is tervben van.",
      "A kezdőoldal, az admin felület, az Újdonságok oldal, az MCP-szerver neve és a dokumentáció is az új nevet viseli. A kliensbeállítások (URL, bejelentkezés) nem változtak, újracsatlakozás nem szükséges.",
    ],
  },
  {
    date: "2026-09-02",
    commit: "5226a84+",
    title: "Salesforce: írás is, nem csak lekérdezés",
    items: [
      "Új, opcionális Salesforce írási toolset (salesforce-write): feladat (Task) és esemény (Event) rögzítése a kapcsolódó ügyfélre/lehetőségre, tetszőleges rekord létrehozása és mezőinek módosítása (pl. Case lezárása, Opportunity szakaszváltás), Chatter-bejegyzés a rekord feedjére, jegyzet csatolása. Eddig a Salesforce-elérés kizárólag lekérdezés volt — amit az MCP-oldal nem tudott, azt most a REST API adja.",
      "Minden Salesforce-írás külön jóváhagyáshoz kötött (confirm=true): az AI-nak előbb meg kell kérdeznie téged, és a rekord a Salesforce-ban a saját nevedben jön létre, a saját jogosultságaiddal. Törlés továbbra sincs.",
      "A mezőneveket és az írhatóságot a gateway a Salesforce leírásából (describe) ellenőrzi a hívás előtt: elgépelt, nem létező vagy csak olvasható mező esetén érthető hibaüzenet jön, nem nyers Salesforce-hiba.",
      "Az írás külön ki-be kapcsolható toolset: az admin felület toolset-listájában letiltható, a globális csak-olvasás mód pedig automatikusan kizárja. A kezdőoldal és az admin felület szövegei is jelzik, ha az írás aktív.",
      "Az audit naplóba az írásoknál bekerül a művelet és a létrejött Salesforce-rekord azonosítója is.",
    ],
  },
  {
    date: "2026-08-31",
    commit: "26c9d43+",
    title: "Salesforce-összekötés (opcionális), adminok és felhasználók",
    items: [
      "Salesforce riportfuttatás: az összesítő (summary/matrix) riportok részletsorai is visszajönnek csoportonként; az alapmezők a felhasználó által ténylegesen látható mezőkre szűrve (mezőszintű biztonság), a nem létező objektumok érthető hibával.",
      "Salesforce-lekérdezések: a válasz pontosan legfeljebb maxItems rekordot ad (eddig a Salesforce 2000-es kötege jött vissza), a nextCursor onnan folytat, ahol abbamaradt. A SOSL-keresés kihagyja az orgban nem elérhető objektumokat (pl. nincs Opportunity) hiba helyett. A Salesforce kapcsolatteszt a valós Salesforce-válaszokhoz igazítva (PKCE-s próba, hibaszöveg kiolvasása).",
      "Admin Salesforce-beállítás: a gateway Callback URL-je másolható, csak olvasható mezőben jelenik meg (ezt a Salesforce Connected Appba kell bemásolni), a Login URL mező pedig érthető hibaüzenetet ad, ha nem Salesforce-domaint (pl. a callback címet) adnak meg.",
      "Admin felület Microsoft-belépéssel: aki a kezdőoldalon bejelentkezett és admin, annak nem kell admin kulcs. Új \"Felhasználók\" fül: minden, a portálon vagy MCP-n keresztül már belépett felhasználó látszik (utolsó aktivitás, MCP-hívások, Salesforce-kapcsolat), innen adható vagy vonható vissza az admin jog, és bontható egy felhasználó Salesforce-kapcsolata. Az admin kulcs csak az első admin létrehozásához (bootstrap) és tartaléknak marad.",
      "Salesforce kapcsolatteszt az admin felületen: Consumer Key/Secret és a Callback URL regisztrációjának ellenőrzése felhasználói bejelentkezés nélkül, plusz a saját összekötött fiók próbája.",
      "Új, opcionális Salesforce toolset a Microsoft 365 mellett: fiókok, kapcsolatok, lehetőségek, ügyek és tetszőleges (egyedi) objektumok lekérdezése, SOQL/SOSL, objektumleírás, egy fiók 360°-os áttekintése (kapcsolatok, pipeline, ügyek, aktivitások), legutóbb megnyitott rekordok, mentett riportok listázása és futtatása.",
      "Csak olvasás: rekord-létrehozás, -módosítás vagy -törlés nincs; a gateway a Salesforce-ban is kizárólag a bejelentkezett felhasználó saját jogosultságaival dolgozik.",
      "Összekötés a kezdőoldalon: Microsoft-bejelentkezés után \"Salesforce összekötése\" — mindenki a saját Salesforce-fiókjával lép be a Salesforce oldalán (OAuth 2.0 + PKCE), a jelszót a gateway nem látja; a kapcsolat bármikor bontható.",
      "Beállítás az admin felületen (Salesforce Connected App Consumer Key/Secret, login URL); amíg nincs kitöltve, a Salesforce toolok nem is jelennek meg.",
      "Nagy találati listák lapozása (nextCursor) a Salesforce-lekérdezéseknél is; minden rekord _source blokkot kap (objektum, id, Lightning-link).",
    ],
  },
  {
    date: "2026-08-28",
    commit: "289da22+",
    title: "Entra felhasználó-letiltás időpontja az audit naplóból",
    items: [
      "Új tool: get-user-account-status-history - egy felhasználó (Object ID vagy UPN) letiltásának/visszaengedélyezésének pontos UTC időpontja, a kezdeményező felhasználó vagy alkalmazás, az eredmény és az auditbejegyzés-azonosító az Entra directory audit naplóból. Csak az accountEnabled-változásokat adja vissza (Disable/Enable account, illetve Update user AccountEnabled true->false), a többi user update-et nem.",
      "Új tool: list-directory-audits - az Entra címtár audit napló szabadon szűrhető lekérdezése (kategória, művelet, célfelhasználó, dátumtartomány), lapozással.",
      "Megőrzési időn (30 nap, P1/P2) kívüli eseménynél egyértelmű \"nem érhető el a naplóban\" válasz, becsült dátum nélkül.",
      "Jogosultság: kizárólag olvasás - AuditLog.Read.All + Directory.Read.All (admin consent), olvasó szerepkörrel (Reports/Security/Global Reader).",
    ],
  },
  {
    date: "2026-08-28",
    commit: "f6d6c30",
    title: "Nagy címtárak és nagy OneNote-jegyzetfüzetek",
    items: [
      "Új \"Újdonságok\" menü: minden telepítés változásai itt, a kezdőoldalon a legfrissebb kivonattal.",
      "Lapozás minden listázó toolban: ha egy válasz csonkolt (truncated), a visszaadott nextCursor értékkel a következő hívás onnan folytatja - így az 500 feletti gyűjtemények (pl. a teljes felhasználói címtár, 2700+ fiók) is végigolvashatók.",
      "list-users: a letiltott fiókok és vendégek is felismerhetők (accountEnabled, userType mezők), 999 elemes Graph-oldalak, szűrés pl. \"accountEnabled eq false\".",
      "OneNote: a szakasz- és jegyzetfüzet-listák túljutnak a 100-as Graph-plafonon ($skip lapozás), és a legutóbb módosított szakasz kerül előre.",
      "OneNote: szakaszcsoportok bejárása (jegyzetfüzet -> szakaszcsoport -> szakaszok) személyes és SharePoint-jegyzetfüzeteknél; a szakaszok hozzák a szülő jegyzetfüzetet és csoportot.",
      "OneNote SharePoint-oldalakon: új toolok a jegyzetfüzet szakaszaihoz, egy szakasz oldalaihoz és az oldal összes szakaszához (list-site-onenote-sections).",
      "OneNote-oldalkeresés: a Graph v1.0 nem támogat teljes szöveges keresést - a tool leírása most a működő utat (címszűrés, szakaszonkénti listázás) ajánlja.",
    ],
  },
  {
    date: "2026-08-27",
    commit: "9007baf",
    title: "Kezdőoldal és írási toolkészletek",
    items: [
      "Kezdőoldal Microsoft-bejelentkezéssel és identitás-önellenőrzéssel; lépésenkénti csatlakozási útmutató ChatGPT, Claude és Claude Code klienshez.",
      "A képességlista az engedélyezett toolprofilból generálódik.",
      "Új írási toolkészletek: naptáresemény létrehozása/módosítása, Teams-üzenetküldés, szabad időpont keresése.",
    ],
  },
  {
    date: "2026-08-25",
    commit: "daf8132",
    title: "Microsoft 365 Reporting MCP v1.0",
    items: ["Első kiadás: Outlook, naptár, Teams, meetingek, OneNote, SharePoint, OneDrive, Loop, keresés és felhasználók olvasása; auditnapló és admin felület."],
  },
];

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export function renderChangelogEntry(e: ChangelogEntry): string {
  return `
  <div class="card">
    <div class="card-head"><h2>${esc(e.title)}</h2><span class="muted">${esc(e.date)} · <code>${esc(e.commit)}</code></span></div>
    <ul>
      ${e.items.map((i) => `<li>${esc(i)}</li>`).join("\n      ")}
    </ul>
  </div>`;
}

/** Full /ujdonsagok page. `nav` is the shared top navigation markup, `head` the shared <head> content (renderHead). */
export function renderChangelogPage(nav: string, head: string): string {
  return `<!doctype html>
<html lang="hu">
<head>
${head}
</head>
<body>
${nav}
<main>
<header class="pagehead">
  <h1>Újdonságok</h1>
  <p class="muted">Minden telepítéskor ide kerülnek a felhasználók számára látható változások, a legfrissebb elöl.</p>
</header>
${CHANGELOG.map(renderChangelogEntry).join("\n")}
</main>
<footer class="muted"><a href="/">← Vissza a kezdőoldalra</a></footer>
</body>
</html>`;
}
