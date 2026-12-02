# Firth & Flax exports

Fictional brand and contacts. Companies and buyers use the published Brand
Admin workbook headers in CSV. Products use vertical Product Data with the
brand's custom Spec Sheet field. Orders use a brand-configured Full order
details CSV, with one row per size and repeated order fields. The fixture
manifest and stated source-access decisions live in
`tests/api/nuorder-brand-admin-fixture.mjs`. The reviewed native price sheet
and Pier SKU mappings are dependencies prepared in the test.

- [Company data workbook](https://helpdesk.nuorder.com/hc/en-us/articles/205620639-Download-Company-data-template-for-brands)
- [Buyer data workbook](https://helpdesk.nuorder.com/hc/en-us/articles/205631239-Download-Buyer-data-template-for-brands)
- [Product data workbook](https://helpdesk.nuorder.com/hc/en-us/articles/206318055-Download-Product-data-template-for-brands)
- [Configuring order export fields](https://helpdesk.nuorder.com/hc/en-us/articles/4411056276763-Order-export-overview)
- [External product links](https://helpdesk.nuorder.com/hc/en-us/articles/360041674671-Add-external-links-in-product-data)

Company codes and UPCs contain leading zeroes. The repeated company row and
duplicate buyer data are deliberate. The addresses include one retained
non-US delivery address. The two 01:30 order timestamps on the day daylight
saving time ended describe separate instants. The private spec sheet and
packing list URLs are synthetic.
