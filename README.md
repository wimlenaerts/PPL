# PPL-oefentool

Een Nederlandstalige webapp om de theorie van PPL(A) te oefenen met meerkeuzevragen. Er zijn tests in oefen- en examenmodus, flashcards, statistieken, een vragenbank met persoonlijke notities, en beheer met een Excel-import.

- **Frontend:** React, Vite, TypeScript, Tailwind (licht en donker thema; werkt op gsm, tablet en desktop)
- **Backend:** Supabase (Postgres met RLS, Auth, Storage) en Netlify Functions
- **Hosting:** Netlify

> De vragen staan niet in deze repository. Ze worden via **Beheer › Importeren** in Supabase gezet. Gebruikers zien nieuwe vragen meteen, zonder dat ze iets moeten doen.

---

## 1. Hoe de beveiliging in elkaar zit

| Onderwerp | Waar en hoe |
|---|---|
| Accounts | Enkel op uitnodiging (Supabase Auth, e-mail en wachtwoord). Zelf registreren staat uit. Wachtwoord minstens 12 tekens. |
| Toegang tot data | RLS op **elke** tabel. `anon` heeft geen enkel tabelrecht (ook geen `select`). Gebruikers lezen en schrijven alleen hun eigen pogingen, antwoorden, vlaggen, notities en meldingen. Vragen, vakken en onderdelen mag alleen een admin wijzigen. |
| Antwoorden | De juiste antwoorden staan in een aparte tabel `question_keys` die alleen een admin kan lezen. Gebruikers krijgen een antwoord enkel via databasefuncties (`SECURITY DEFINER`) die zelf de gebruiker en de toestand controleren. |
| Examenmodus | De juiste antwoorden worden pas na het indienen meegestuurd. Nakijken, score en slaagbeslissing gebeuren op de server. De server houdt ook de klok bij en weigert antwoorden na de tijdslimiet. Zolang een examen loopt, zijn de vragen daaruit ook niet op te zoeken via de vragenbank, een oefentest of flashcards. |
| Sleutels | De frontend kent enkel de publieke anon-sleutel. De `service_role`-sleutel staat alleen in de omgevingsvariabelen van Netlify Functions en wordt alleen gebruikt voor gebruikersbeheer (uitnodigen, link maken, deactiveren, verwijderen), nadat de functie het JWT en de admin-rol van de aanroeper heeft gecontroleerd, en door de geplande functie keep-alive (leest één rij; niet via een URL aan te roepen). |
| Afbeeldingen | Staan in een **privé** bucket en worden getoond via ondertekende links die 1 uur geldig zijn, en dat alleen voor actieve, aangemelde gebruikers. |
| Invoer | Alles wordt op de server gevalideerd: zod in de functies, en controles en constraints in de databasefuncties en tabellen. Tekst uit Excel wordt altijd als platte tekst getoond, nooit als HTML. |
| HTTP-headers | `netlify.toml`: strikte CSP (geen inline scripts of stijlen), HSTS, `X-Frame-Options: DENY`, `nosniff`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` en een Permissions-Policy. |

De geautomatiseerde tests (`tests/db/security.test.ts`) bewijzen onder meer het volgende:
(a) `anon` kan geen enkele tabel, geen opslag en geen enkele functie gebruiken;
(b) gebruiker A kan de gegevens van gebruiker B niet lezen of wijzigen;
(c) een gewone gebruiker kan vragen, opties, sleutels, afbeeldingen, vakken en onderdelen niet wijzigen.

---

## 2. Supabase instellen

1. **Maak een project** op [supabase.com](https://supabase.com). Kies bij voorkeur een EU-regio en noteer het databasewachtwoord.
2. **Voer de migraties uit** uit `supabase/migrations/`, in volgorde van bestandsnaam.
   - Met de Supabase CLI:
     ```bash
     npx supabase login
     ```
     ```bash
     npx supabase link --project-ref <jouw-project-ref>
     ```
     ```bash
     npx supabase db push
     ```
   - Of zonder CLI: kopieer elk bestand (`…0001_schema.sql` t.e.m. `…0007_dubbels.sql`) één voor één in **SQL Editor** en voer het uit.
   - Daarna `…0009_extra_velden.sql` (extra velden per vraag: vraagcode, thema, bron, extra uitleg, …).
   - **`…0008_dubbels_uniek.sql` pas later:** voer dit pas uit nadat *Beheer › Dubbels* geen echte dubbels meer toont. Staan er nog dubbels in, dan stopt het script met een melding en verandert er niets.

   Daarmee bestaan alle tabellen, RLS-regels, functies, de twee privé buckets (`question-images` en `imports`) en de vakken 10 t.e.m. 90.

   **Bestaande installatie bijwerken:** voer enkel de nieuwe migratiebestanden uit (bv. `…0006_excel_import.sql` voor de Excel-import) in de SQL Editor. Ze zijn bedoeld om één keer, in volgorde, uitgevoerd te worden.
3. **Auth instellen** (Authentication):
   - *Sign In / Providers › Email*: Email aan. **"Allow new users to sign up" uit.** "Confirm email" aan.
   - *Sign In / Providers › Email*: Minimum password length **12**. Zet bij "Password requirements" bij voorkeur "lowercase, uppercase letters and digits".
   - *URL Configuration*: **Site URL** = je Netlify-adres (bv. `https://jouw-site.netlify.app`). Voeg bij **Redirect URLs** `https://jouw-site.netlify.app/wachtwoord-instellen` toe. Voeg voor lokale ontwikkeling ook `http://localhost:5173/wachtwoord-instellen` toe.
   - *Emails › Templates* (optioneel): vertaal de mails "Invite user" en "Reset password" naar het Nederlands. Laat `{{ .ConfirmationURL }}` staan.
   - **E-mail:** de ingebouwde e-maildienst van Supabase verstuurt maar **2 mails per uur** en mailt **alleen naar leden van je Supabase-team**. Andere adressen krijgen geen uitnodiging (fout `email_address_not_authorized`). Koppel daarom een eigen SMTP-dienst (*Authentication › Emails › SMTP Settings*). Daarna wordt de limiet 30 mails per uur; je past ze aan onder *Authentication › Rate Limits*. Zonder SMTP kun je in *Beheer › Gebruikers* ook **Link kopiëren** gebruiken en de link zelf doorsturen.
4. **Data API** (Project Settings › Data API): laat enkel het schema `public` blootgesteld.
5. **Eerste beheerder maken:**
   - Nodig jezelf uit via *Authentication › Users › Invite user*.
   - Open de link in de mail en stel een wachtwoord in. Dat werkt pas als de site op Netlify staat (stap 3), of lokaal.
   - Maak jezelf admin in de SQL Editor:
     ```sql
     update public.profiles set role = 'admin' where email = 'jouw@adres.be';
     ```
   - Daarna nodig je iedereen uit via **Beheer › Gebruikers** in de app.
6. Noteer bij *Project Settings › API keys*: de **Project URL**, de **anon / publishable key** en de **service_role / secret key**. De laatste is geheim.

---

## 3. Netlify instellen

1. *Add new site › Import an existing project*: kies deze GitHub-repository. Netlify leest de build-instellingen uit `netlify.toml`: `npm run build`, map `dist`, functies in `netlify/functions`.
2. Zet in *Site configuration › Environment variables*:

   | Variabele | Waarde | Geheim? |
   |---|---|---|
   | `VITE_SUPABASE_URL` | Project URL | nee (komt in de bundel) |
   | `VITE_SUPABASE_ANON_KEY` | anon / publishable key | nee (komt in de bundel; ontworpen om publiek te zijn) |
   | `SUPABASE_URL` | Project URL | nee |
   | `SUPABASE_ANON_KEY` | anon / publishable key | nee |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role / secret key | **JA**: markeer als *secret*, scope enkel *Functions* |
   | `SITE_URL` | `https://jouw-site.netlify.app` | nee |

   Zet de service-sleutel **nooit** in een variabele die met `VITE_` begint, want dan komt hij in de JavaScript-bundel.
   `netlify.toml` zet `SECRETS_SCAN_OMIT_KEYS` voor de publieke waarden, zodat de geheimenscanner van Netlify de build niet onterecht blokkeert.
3. Deploy. Pas daarna in Supabase de **Site URL** en **Redirect URLs** aan naar het definitieve adres (zie 2.3), en zet `SITE_URL` in Netlify op hetzelfde adres.
4. Controleer na de deploy de headers, bijvoorbeeld met [securityheaders.com](https://securityheaders.com), of met:
   ```bash
   curl -sI https://jouw-site.netlify.app
   ```

---

## 4. Gebruik

- **Gebruikers beheren:** Beheer › Gebruikers.
  - *Uitnodigen* stuurt een mail. *Link kopiëren* maakt dezelfde link zonder mail, om zelf door te sturen.
  - *Opnieuw uitnodigen* verschijnt zolang iemand zijn uitnodiging nog niet aanvaard heeft.
  - *Deactiveren*: die persoon kan niet meer aanmelden en ziet niets meer, ook niet met een nog geldige sessie. *Activeren* zet dat terug.
  - *Verwijderen* wist het account en alle oefengegevens van die persoon definitief.
- **Vragen importeren of bijwerken (Excel):** Beheer › Importeren.
  1. Kies het vak. Download het **lege sjabloon**, of **exporteer de vragen van dat vak** om ze aan te passen.
  2. Vul één rij per vraag in (het tabblad *Uitleg* in het bestand beschrijft elke kolom):

     | Kolom | Inhoud |
     |---|---|
     | `id` | Verborgen kolom. Leeg = nieuwe vraag. Ingevuld (na een export) = die vraag wordt bijgewerkt. Niet zelf wijzigen. |
     | `vraag` | De vraagtekst (verplicht). |
     | `A` t.e.m. `E` | De antwoordmogelijkheden. Minstens A en B, zonder gaten. |
     | `juist` | De letter van het juiste antwoord. `C*` = juist antwoord C, maar niet bevestigd. `?` of leeg = nog onbekend: de vraag blijft dan verborgen. |
     | `bevestigd` | `ja` of `nee` (optioneel). |
     | `uitleg` | Optionele uitleg, getoond na het antwoorden. |
     | `afbeelding` | Optioneel: bestandsnaam of -namen (gescheiden door `;`) uit het zip-bestand. |
     | `status` | `actief` (standaard) of `inactief` om een vraag te verbergen. |

  3. Upload het Excel-bestand en, als er afbeeldingen zijn, een `.zip` met die afbeeldingen. Klik *Controleren*.
  4. Je krijgt per rij een voorbeeld: **nieuw**, **bijwerken** (met wat er wijzigt), **ongewijzigd**, **bestaat al** of **fout** (met de reden). Vink rijen af die je niet wilt en klik *Bevestigen en opslaan*.

  Er wordt **geen herkomst** opgeslagen: geen bronbestand, geen delen of reeksen, enkel de vraag met antwoorden. Opnieuw uploaden maakt geen dubbels: identieke vragen worden herkend (zelfde tekst en antwoorden, per vak), ook als ze inactief staan. Bij bijwerken blijven de statistieken en de antwoordgeschiedenis van gebruikers bewaard.
- **Een upload ongedaan maken:** onderaan Beheer › Importeren staat *Eerdere uploads*. *Op inactief* verbergt alle vragen die met dat bestand **toegevoegd** werden; statistieken en oude testresultaten blijven bewaard. Met *Terug activeren* staan ze weer online (vragen zonder juist antwoord blijven verborgen). Vragen die met een upload enkel **bijgewerkt** werden, veranderen hierdoor niet.
- **Oude Word-bestanden omzetten:** eenmalig naar het Excel-formaat (+ zip met afbeeldingen) met
  ```bash
  npm run word-naar-excel -- <uitvoermap-buiten-de-repo> pad/naar/*.docx
  ```
  Dubbels worden weggelaten. Vragen met minder dan twee antwoordmogelijkheden komen in een apart tabblad *Onvolledig*, dat niet geïmporteerd wordt.
- **Dubbels:** de import herkent een vraag die al bestaat in hetzelfde vak (zelfde vraag en antwoordmogelijkheden, los van hoofdletters, accenten, leestekens, volgorde van de antwoorden en een nummer vooraan zoals "(nr.12)"). Zo'n rij wordt overgeslagen (*bestaat al – overgeslagen*), of de bestaande vraag wordt aangevuld als Excel een juist antwoord, uitleg of afbeelding heeft die nog ontbrak (*bestaat al – aanvullen*). Dubbels binnen één bestand worden één keer toegevoegd.
  *Beheer › Dubbels › Dubbels zoeken* toont echte dubbels en bijna-dubbels (zelfde tekst, licht andere antwoorden of een ander juist antwoord). *Samenvoegen* downloadt eerst een back-up van de hele vragenbank. Daarna gaan antwoordgeschiedenis, statistieken, vlaggen, notities en meldingen naar de vraag die blijft. Elke verwijderde vraag wordt ook in de tabel `question_merge_log` bewaard.
- **Vragen beheren:** Beheer › Vragen. Je kunt vragen toevoegen, bewerken, op inactief of onvolledig zetten, afbeeldingen toevoegen en de volledige bank exporteren als JSON (inclusief antwoorden: bewaar die export veilig).
- **Meldingen:** Beheer › Meldingen. Hier komen de fouten die gebruikers bij een vraag melden.
- **Vakken en onderdelen:** Beheer › Vakken. Je kunt per vak de slaaggrens en het aantal seconden per examenvraag instellen.

---

## 5. Supabase wakker houden

Supabase pauzeert een gratis project na 7 dagen met weinig activiteit op de database. De functie `netlify/functions/keep-alive.ts` is een **Netlify Scheduled Function**: Netlify voert ze om de 6 uur uit en ze leest één rij uit de database. Ze gebruikt `SUPABASE_URL` en `SUPABASE_SERVICE_ROLE_KEY`, die al ingesteld zijn. Je ziet ze in Netlify onder *Logs › Functions › keep-alive* (met "Next run" en de logregels).

Wordt het project toch gepauzeerd, dan blijven alle gegevens bewaard. Zet het weer aan via het Supabase-dashboard › project › **Resume project**. Het gratis abonnement maakt geen automatische back-ups: maak er zelf een met de workflow hieronder (hoofdstuk 6).

---

## 6. Testomgeving en back-ups

Er zijn drie knoppen in **GitHub › Actions** (kies links de workflow en klik **Run workflow**):

| Workflow | Wat doet ze | Raakt de echte database? |
|---|---|---|
| **Database: back-up** | Maakt een back-up van alle gegevens van de app (vragen, antwoorden, resultaten, voortgang) en van de gebruikersaccounts. Versleuteld bewaard bij de run, 90 dagen. De samenvatting van de run toont het aantal rijen per tabel. | Enkel lezen |
| **Database: kopie naar test** | Voert de migraties uit in de testdatabase, wist die en zet er een kopie van de echte gegevens en afbeeldingen in. Typ `TEST` ter bevestiging. Kies bij *Use workflow from* de branch die je wilt testen. | Enkel lezen |
| **Database: back-up terugzetten** | Zet een back-up terug in de test- of de echte database. Voor de echte database typ je `ZET TERUG IN PRODUCTIE`; eerst wordt de huidige toestand nog bewaard. | Ja, als je *productie* kiest |

**Maak een back-up vóór elke databasewijziging** (een nieuwe migratie in de SQL Editor).

**Terugzetten:** open de run van de back-up en noteer het nummer achteraan in de adresbalk (`…/actions/runs/1234567890`). Start *Database: back-up terugzetten* met dat nummer. Alles wat na de back-up bijgekomen is, verdwijnt dan uit die database. Zonder GitHub kan het ook met de scripts in `scripts/db/` (`restore.sh`), na het ontsleutelen met `gpg -d`.

**Eenmalig instellen**

1. *Testproject:* maak in Supabase een tweede project (bv. `vliegen-test`, regio Central EU). Stel Authentication in zoals in hoofdstuk 2, stap 3, met als Site URL `https://vliegen.netlify.app` en als Redirect URL `https://**--vliegen.netlify.app/**`. Voer **geen** migraties uit in de SQL Editor: de workflow doet dat.
2. *Verbindingsadressen:* in elk project › **Connect** › *Session pooler*. Het adres ziet eruit als `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres`. Vul het databasewachtwoord in. Gebruik een wachtwoord met enkel letters en cijfers, of stel er zo een in via *Database › Settings › Reset database password* (de app zelf gebruikt dit wachtwoord niet).
3. *Geheimen in GitHub* (*Settings › Secrets and variables › Actions › New repository secret*):

   | Naam | Waarde |
   |---|---|
   | `PROD_DB_URL` | verbindingsadres van het echte project |
   | `TEST_DB_URL` | verbindingsadres van het testproject |
   | `BACKUP_PASSPHRASE` | zelfgekozen wachtwoord van minstens 16 tekens om de back-ups te versleutelen. **Bewaar het ook elders**: zonder dit wachtwoord is een back-up onbruikbaar. |
   | `PROD_SUPABASE_URL`, `PROD_SERVICE_ROLE_KEY` | Project URL en service_role-sleutel van het echte project (voor de afbeeldingen) |
   | `TEST_SUPABASE_URL`, `TEST_SERVICE_ROLE_KEY` | idem van het testproject |
4. *Netlify:* geef in *Project configuration › Environment variables* de variabelen `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` en `SUPABASE_SERVICE_ROLE_KEY` een **andere waarde voor Deploy Previews**: die van het testproject. Zo praat een testlink (deploy preview) met de testdatabase en de echte site met de echte.

---

## 7. Lokaal ontwikkelen

```bash
npm install
```
```bash
cp .env.example .env
```
Vul `.env` in en start dan:
```bash
npm run dev
```
Voor de Netlify Functions lokaal gebruik je `npx netlify dev`.

Een rapport van oude Word-bestanden zonder databank (wat het omzetscript zou herkennen):
```bash
npx tsx scripts/import-report.ts pad/naar/*.docx --detail
```

### Tests

- Unit-tests (parser, functie-autorisatie):
  ```bash
  npm run test:unit
  ```
- Databasetests (RLS, examenlogica, import, statistieken). Ze draaien tegen een lokale PostgreSQL 16 met een kleine Supabase-stub (rollen `anon`/`authenticated`/`service_role`, `auth.uid()`, `storage`):
  ```bash
  npm run db:local
  ```
  ```bash
  npm run test:db
  ```
- Of tegen de echte lokale Supabase-stack (Docker):
  ```bash
  npx supabase start
  ```
  ```bash
  TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres TEST_SKIP_STUB=1 npm run test:db
  ```
- Alles:
  ```bash
  npm test
  ```

De tests maken telkens een nieuwe databank `ppl_test` aan en voeren alle migraties uit.

---

## 8. Beveiligingsreview: wat is gedekt en wat niet

**Gedekt en getest:** RLS op alle tabellen; anon heeft niets; geen toegang tot andermans gegevens; geen schrijfrechten op inhoud voor gewone gebruikers; geen antwoorden tijdens een examen (ook niet via de vragenbank, oefentests of flashcards); nakijken en de klok op de server; privé opslag met ondertekende links; gedeactiveerde gebruikers zien niets; de functies weigeren een ontbrekend of ongeldig JWT en niet-admins; de service-sleutel komt niet in de bundel (`scripts/check-bundle.mjs` controleert dat automatisch na elke build en laat de build anders falen).

**Niet gedekt of bewust aanvaard:**

1. **Geen controle op gelekte wachtwoorden.** Dat was een bewuste keuze. Supabase kan dit aanzetten (betaald plan: *Leaked password protection*).
2. **Oefenmodus en flashcards tonen antwoorden.** Dat hoort bij het doel. Een gebruiker kan zo de antwoorden van alle vragen verzamelen. Wie toegang heeft, kan dus in principe de bank kopiëren. Dat valt niet te voorkomen bij een oefentool.
3. **De examenklok** loopt op de server via een hartslag. Een gebruiker die de verbinding verbreekt, verliest per onderbreking hoogstens 30 seconden "gratis" tijd. Het is geen echt proctored examen.
4. **Geen tweestapsverificatie (MFA)** en geen eigen limiet op aanmeldpogingen, behalve de standaard rate limits van Supabase Auth.
5. **Ondertekende afbeeldingslinks** blijven 1 uur geldig, ook als iemand ze doorstuurt.
6. **Testomgeving:** de databasetests draaien tegen PostgreSQL met een Supabase-stub, niet tegen het gehoste Supabase. De Netlify Functions zijn getest met een gemockte Supabase. Er is geen end-to-end-test tegen echte Supabase Auth (GoTrue) en Storage. Na de eerste deploy is het nodig om handmatig een uitnodiging, het instellen van een wachtwoord, een import en het tonen van een afbeelding te controleren.
7. **Back-ups en logging:** dat hangt af van het Supabase-plan (dagelijkse back-ups vanaf Pro). Er is geen eigen audit-log van admin-acties, behalve `import_batches` (welke beheerder wanneer welk bestand uploadde, en het resultaat per rij).
8. **De JSON- en Excel-export bevatten alle antwoorden.** Bewaar die bestanden veilig en zet ze nooit in de repository.
9. **Afhankelijkheden:** voer regelmatig `npm audit` uit en houd Supabase en Netlify up-to-date. De CSP laat verbindingen toe naar elk `*.supabase.co`-subdomein. Je kunt dat verstrengen tot je eigen project-URL.
10. **Uploadbestanden:** het Excel- en zip-bestand komen eerst in de privébucket `imports` (enkel beheerders). Ze worden verwijderd na *Bevestigen*, of bij je volgende *Controleren* als je een voorbeeld niet bevestigde. Het allerlaatste, niet-bevestigde voorbeeld blijft dus in die privébucket staan tot je opnieuw iets controleert. Het Excel-bestand wordt op de server gelezen met een eigen, beperkte lezer (jszip + xmldom, geen formules of macro's), met limieten op grootte, rijen en kolommen.
