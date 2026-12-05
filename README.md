# PPL-oefentool

Een Nederlandstalige webapp om de theorie van PPL(A) te oefenen met meerkeuzevragen. Er zijn tests in oefen- en examenmodus, flashcards, statistieken, een vragenbank met persoonlijke notities, en beheer met een Word-import.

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
| Sleutels | De frontend kent enkel de publieke anon-sleutel. De `service_role`-sleutel staat alleen in de omgevingsvariabelen van Netlify Functions en wordt alleen gebruikt voor gebruikersbeheer (uitnodigen, deactiveren), nadat de functie het JWT en de admin-rol van de aanroeper heeft gecontroleerd. |
| Afbeeldingen | Staan in een **privé** bucket en worden getoond via ondertekende links die 1 uur geldig zijn, en dat alleen voor actieve, aangemelde gebruikers. |
| Invoer | Alles wordt op de server gevalideerd: zod in de functies, en controles en constraints in de databasefuncties en tabellen. Tekst uit Word wordt altijd als platte tekst getoond, nooit als HTML. |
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
   - Of zonder CLI: kopieer elk bestand (`…0001_schema.sql` t.e.m. `…0005_seed_subjects.sql`) één voor één in **SQL Editor** en voer het uit.

   Daarmee bestaan alle tabellen, RLS-regels, functies, de twee privé buckets (`question-images` en `imports`) en de vakken 10 t.e.m. 90.
3. **Auth instellen** (Authentication):
   - *Sign In / Providers › Email*: Email aan. **"Allow new users to sign up" uit.** "Confirm email" aan.
   - *Sign In / Providers › Email*: Minimum password length **12**. Zet bij "Password requirements" bij voorkeur "lowercase, uppercase letters and digits".
   - *URL Configuration*: **Site URL** = je Netlify-adres (bv. `https://jouw-site.netlify.app`). Voeg bij **Redirect URLs** `https://jouw-site.netlify.app/wachtwoord-instellen` toe. Voeg voor lokale ontwikkeling ook `http://localhost:5173/wachtwoord-instellen` toe.
   - *Emails › Templates* (optioneel): vertaal de mails "Invite user" en "Reset password" naar het Nederlands. Laat `{{ .ConfirmationURL }}` staan.
   - Standaard verstuurt Supabase maar enkele mails per uur. Stel voor meer gebruikers een eigen SMTP-server in (*Emails › SMTP Settings*).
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

- **Gebruikers uitnodigen of deactiveren:** Beheer › Gebruikers. Een gedeactiveerde gebruiker kan niet meer aanmelden en ziet niets meer, ook niet met een nog geldige sessie.
- **Vragen importeren:**
  1. Ga naar Beheer › Importeren, kies het vak en upload het `.docx`-bestand.
  2. Je krijgt per deel een voorbeeld met een rapport: gevonden, importeerbaar, zonder antwoord, niet bevestigd, dubbel, mogelijk dubbel, overgeslagen en afbeeldingen. Daaronder staan de waarschuwingen en de weggelaten zinnen.
  3. Pas vragen aan of sluit ze uit en bevestig.

  Een bestand opnieuw importeren maakt geen dubbels: identieke vragen worden herkend aan een inhoudshash per vak, en bestaande statistieken blijven bewaard.
- **Vragen beheren:** Beheer › Vragen. Je kunt vragen toevoegen, bewerken, op inactief of onvolledig zetten, afbeeldingen toevoegen en de volledige bank exporteren als JSON (inclusief antwoorden: bewaar die export veilig).
- **Meldingen:** Beheer › Meldingen. Hier komen de fouten die gebruikers bij een vraag melden.
- **Vakken en onderdelen:** Beheer › Vakken. Je kunt per vak de slaaggrens en het aantal seconden per examenvraag instellen.

---

## 5. Lokaal ontwikkelen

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

Een importrapport van Word-bestanden zonder databank:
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

## 6. Beveiligingsreview: wat is gedekt en wat niet

**Gedekt en getest:** RLS op alle tabellen; anon heeft niets; geen toegang tot andermans gegevens; geen schrijfrechten op inhoud voor gewone gebruikers; geen antwoorden tijdens een examen (ook niet via de vragenbank, oefentests of flashcards); nakijken en de klok op de server; privé opslag met ondertekende links; gedeactiveerde gebruikers zien niets; de functies weigeren een ontbrekend of ongeldig JWT en niet-admins; de service-sleutel komt niet in de bundel (`scripts/check-bundle.mjs` controleert dat automatisch na elke build en laat de build anders falen).

**Niet gedekt of bewust aanvaard:**

1. **Geen controle op gelekte wachtwoorden.** Dat was een bewuste keuze. Supabase kan dit aanzetten (betaald plan: *Leaked password protection*).
2. **Oefenmodus en flashcards tonen antwoorden.** Dat hoort bij het doel. Een gebruiker kan zo de antwoorden van alle vragen verzamelen. Wie toegang heeft, kan dus in principe de bank kopiëren. Dat valt niet te voorkomen bij een oefentool.
3. **De examenklok** loopt op de server via een hartslag. Een gebruiker die de verbinding verbreekt, verliest per onderbreking hoogstens 30 seconden "gratis" tijd. Het is geen echt proctored examen.
4. **Geen tweestapsverificatie (MFA)** en geen eigen limiet op aanmeldpogingen, behalve de standaard rate limits van Supabase Auth.
5. **Ondertekende afbeeldingslinks** blijven 1 uur geldig, ook als iemand ze doorstuurt.
6. **Testomgeving:** de databasetests draaien tegen PostgreSQL met een Supabase-stub, niet tegen het gehoste Supabase. De Netlify Functions zijn getest met een gemockte Supabase. Er is geen end-to-end-test tegen echte Supabase Auth (GoTrue) en Storage. Na de eerste deploy is het nodig om handmatig een uitnodiging, het instellen van een wachtwoord, een import en het tonen van een afbeelding te controleren.
7. **Back-ups en logging:** dat hangt af van het Supabase-plan (dagelijkse back-ups vanaf Pro). Er is geen eigen audit-log van admin-acties, behalve `import_batches`.
8. **De JSON-export bevat alle antwoorden.** Bewaar het bestand veilig.
9. **Afhankelijkheden:** voer regelmatig `npm audit` uit en houd Supabase en Netlify up-to-date. De CSP laat verbindingen toe naar elk `*.supabase.co`-subdomein. Je kunt dat verstrengen tot je eigen project-URL.
