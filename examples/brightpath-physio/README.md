# Brightpath Physio

Brightpath is a fictional group of four Leeds physiotherapy clinics with 30 practitioners. A central Leeds stockroom supplies the clinic coordinators with tape, resistance bands and other consumables. Each coordinator has a trade account for their clinic. The portal is for supplies purchasing.

Use a fresh local Barrow installation. [settings.json](settings.json) holds the example values used by the [browser check](../../RUN-LOCALLY.md#check-an-adaptation). Follow the [adaptation guide](../../docs/ADAPT-BARROW.md) for the application controls and API.

1. Publish **Brightpath Physio** with the **Forest** accent (`#166534`) and **White** canvas. Rename Catalog, Line sheets and Orders to **Clinic supplies**, **Supply lists** and **Supply orders**. The example support URL is reserved for demonstration. Use your own HTTPS support page in a real installation.
2. Create one account per clinic. Copy its ID, name and site tag from `settings.json`. Enter Leeds as the city and leave State blank. For local buyer review, use `member@dev.localhost` for Headingley and a unique `.test` email for each other clinic. Enter a distinct placeholder Pier customer ID per clinic. Use exact Pier customer IDs and agreed price lines once connecting stock.
3. Set **Price book currency** to GBP and **Minimum order** to `4500` for each clinic. The central stockroom asks coordinators to combine small requests until they reach £45 to cut repeat picking trips. This replaces the new-account minimum of zero for these four accounts using the built-in rule.
4. In Accounts, search `site:headingley`. Confirm only Headingley appears with the tag and £45 minimum. Download **Accounts (CSV)** from Data and check all four account rows for `GBP`, `4500` and their site tag. Use the [local buyer review](../../docs/GETTING-STARTED.md#invite-a-stockist) to check the Headingley buyer's branding and labels.

The local configuration and export check works without Pier. Live requests use Pier inventory and require real customer IDs, agreed SKUs and stock. Barrow's public trade application and structured address workflows are US-oriented. The example uses manually provisioned accounts and leaves structured addresses empty. It exercises clinic supplies ordering settings and stores no clinical data.
