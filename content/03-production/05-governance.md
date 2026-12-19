---
id: p3-governance
title: Governance in practice: access design, row filters, column masks, tags, lineage and audit
week: 10
minutes: 120
type: lesson
workspace: Catalog=/explore/data; SQL editor=/sql/editor
---
Governance is what makes a data platform usable by a whole company: the right people see the right data, sensitive data is protected, and everyone can find out where a number came from. In Unity Catalog it's all built in. This lesson moves from "what is a grant" (Phase 1) to **designing** access for a real platform.

## Designing access for the flagship

Think in **groups and layers**, never individuals:

| Group | bronze | silver | gold | Notes |
|---|---|---|---|---|
| `data_engineers` | `ALL PRIVILEGES` (dev) / read (prod) | same | same | In prod, only the CI service principal writes |
| `analysts` | none | none, or `SELECT` on selected tables | `SELECT` | Read curated data only |
| `pii_readers` | n/a | n/a | sees unmasked emails | A small, audited group |
| `svc_ci_prod` (service principal) | owner / `MODIFY` | owner / `MODIFY` | owner / `MODIFY` | Deploys and runs prod |

```sql
-- analysts: read gold only
GRANT USE CATALOG ON CATALOG workspace TO `analysts`;
GRANT USE SCHEMA, SELECT ON SCHEMA workspace.gold TO `analysts`;

-- engineers: read everything in prod-like schemas, change nothing by hand
GRANT USE SCHEMA, SELECT ON SCHEMA workspace.bronze TO `data_engineers`;
GRANT USE SCHEMA, SELECT ON SCHEMA workspace.silver TO `data_engineers`;
GRANT USE SCHEMA, SELECT ON SCHEMA workspace.gold   TO `data_engineers`;

-- check, then take something away
SHOW GRANTS ON SCHEMA workspace.gold;
REVOKE SELECT ON SCHEMA workspace.gold FROM `analysts`;
GRANT SELECT ON SCHEMA workspace.gold TO `analysts`;
```

Free Edition has no `analysts` or `data_engineers` groups. Use `` `account users` `` to run these, and treat the table as your design document. Put it in the README.

## Column masks: hide sensitive values

A **column mask** is a SQL function applied **every time** the column is read, by anyone, including the table owner. The function decides what each user sees.

```sql
CREATE SCHEMA IF NOT EXISTS workspace.gold;

CREATE OR REPLACE TABLE workspace.gold.customers_demo AS
SELECT * FROM VALUES
  (1, 'Ana Ruiz',   'ana@example.com',  'US-West'),
  (2, 'Ben Okafor', 'ben@example.com',  'US-East'),
  (3, 'Chen Wei',   'chen@example.com', 'EU')
AS t(customer_id, name, email, region);

CREATE OR REPLACE FUNCTION workspace.gold.mask_email(email STRING)
RETURN CASE WHEN is_account_group_member('pii_readers') THEN email
            ELSE regexp_replace(email, '^[^@]+', '***') END;

ALTER TABLE workspace.gold.customers_demo ALTER COLUMN email SET MASK workspace.gold.mask_email;

SELECT * FROM workspace.gold.customers_demo;   -- you see ***@example.com, even though you own the table
```

You're not in `pii_readers`, so you see the masked value. That proves masks apply to owners too: ownership doesn't bypass them.

## Row filters: hide rows

```sql
CREATE OR REPLACE FUNCTION workspace.gold.region_filter(region STRING)
RETURN is_account_group_member('all_regions') OR region = 'US-West';

ALTER TABLE workspace.gold.customers_demo SET ROW FILTER workspace.gold.region_filter ON (region);

SELECT * FROM workspace.gold.customers_demo;   -- only Ana's row
```

In a real system, the filter usually looks up a **mapping table** (user or group → allowed regions), so access changes are data changes, not code changes:

```sql
-- sketch: allowed regions per group, maintained by the governance team
-- CREATE FUNCTION workspace.gold.region_filter_v2(row_region STRING)
-- RETURN EXISTS (SELECT 1 FROM workspace.gold.region_access a
--                WHERE a.region = row_region AND is_account_group_member(a.group_name))
-- (Name the parameter differently from the column: inside the subquery, a bare `region`
--  would bind to a.region and the filter would allow everything.)
```

| Technique | Protects | Applies to | Typical use |
|---|---|---|---|
| Privileges (GRANT) | Whole objects | Principals granted | Who can read a table at all |
| **Column mask** | Values in a column | Everyone; the function decides | PII: emails, phones, IDs |
| **Row filter** | Rows | Everyone; the function decides | Regional or tenant data |
| Dynamic view | Rows/columns via a view | View readers | Older pattern, still common |
| **ABAC policies** (tag-based) | Columns/rows by **tag** across many tables | Policy scope | Large estates: "mask every column tagged `pii`" |

> **Note:** **Attribute-based access control (ABAC)** lets admins write a policy once, e.g. "mask every column tagged `pii=email` unless the user is in `pii_readers`", and it applies automatically to every current and future table with that tag. It's how large companies govern thousands of tables. Know the concept for interviews, even if you can't try every feature on Free Edition.

## Tags and comments: make data findable

```sql
COMMENT ON TABLE workspace.gold.customers_demo IS 'Demo customers for governance features. Grain: customer.';
ALTER TABLE workspace.gold.customers_demo SET TAGS ('domain' = 'sales', 'contains_pii' = 'true');
ALTER TABLE workspace.gold.customers_demo ALTER COLUMN email SET TAGS ('pii' = 'email');

SELECT * FROM workspace.information_schema.column_tags WHERE table_name = 'customers_demo';
SELECT * FROM workspace.information_schema.table_tags  WHERE table_name = 'customers_demo';
```

Good comments also make Genie and the assistant much better at answering questions about your data. Catalog Explorer can **draft comments with AI**. Review them before saving.

## Lineage and audit

**Lineage.** Open `workspace.gold.fact_orders` in the [Catalog](ws:/explore/data), then the **Lineage** tab:
- upstream: silver tables, bronze, volumes
- downstream: `daily_revenue` and your dashboard
- **column-level** lineage: click a column to see which source columns feed it

Screenshot it for your README. You can also query lineage with SQL:

```sql
SELECT source_table_full_name, target_table_full_name, entity_type, event_time
FROM system.access.table_lineage
WHERE target_table_full_name LIKE 'workspace.gold.%'
ORDER BY event_time DESC
LIMIT 50;
```

**Audit.** In companies, `system.access.audit` records who accessed or changed what: logins, grants, table reads, permission changes. Security teams build alerts on it.

```sql
SELECT event_time, user_identity.email, action_name, request_params
FROM system.access.audit
WHERE action_name IN ('updatePermissions', 'createTable', 'deleteTable')
ORDER BY event_time DESC
LIMIT 50;
```

> **Free Edition:** System tables may be limited or unavailable on Free Edition. If a `system.*` query fails, read the lineage in the Catalog UI instead, and keep these queries in your notes. You'll use them on day one at a company.

## Clean up

```sql
ALTER TABLE workspace.gold.customers_demo DROP ROW FILTER;
ALTER TABLE workspace.gold.customers_demo ALTER COLUMN email DROP MASK;
```

## Data sharing beyond your workspace

- **Delta Sharing** shares tables with other organizations (or platforms) without copying data. Recipients read live data through an open protocol.
- **Clean rooms** let two parties join data without either seeing the other's raw rows.

Both use UC permissions and audit. Expect a question like "how would you share data with a partner?", and answer **Delta Sharing**, not "export a CSV".

> **On the job:** Common governance tickets in a junior's first months:
> - "Grant team X access to table Y": grant to the **group**, at the right level, and check whether it contains PII.
> - "Why can't I see table Z?": check USE CATALOG / USE SCHEMA first.
> - "Mask this new PII column": add the mask and tag the column.
> - "Who changed this table?": check `DESCRIBE HISTORY` and the audit log.

> **Common mistake:** Granting `ALL PRIVILEGES` on a catalog "to unblock someone". It's quick, but it includes `MODIFY` and schema creation, and nobody remembers to take it back. Grant the minimum (usually `USE` + `SELECT` on a schema), and fix the request properly.

```quiz
Q: You own a table with a column mask that shows real emails only to pii_readers. You aren't in that group. What do you see?
- [ ] Real emails, because owners bypass masks
- [x] Masked emails: the mask function applies to everyone, including owners
- [ ] An error
> Masks and row filters are evaluated for every reader. Ownership doesn't bypass them.

Q: Your company has 3,000 tables, and every column tagged pii=email must be masked. What scales best?
- [ ] A column mask on each column, set by hand
- [x] A tag-based ABAC policy
- [ ] Dynamic views over every table
> ABAC applies one policy to every current and future table with the tag.

Q: An analyst needs to read gold tables. What's the least-privilege grant?
- [ ] ALL PRIVILEGES on the catalog
- [x] USE CATALOG on the catalog, plus USE SCHEMA and SELECT on the gold schema, granted to their group
- [ ] SELECT on every table, granted to the user
> Grant to groups, at the schema level, and only the privileges needed.

Q: A partner company needs live access to one gold table. Best approach?
- [ ] A nightly CSV export to their FTP
- [x] Delta Sharing
- [ ] Give them a user in your workspace
> Delta Sharing shares live data without copying, under UC governance and audit.
```

## Checklist
- [ ] Write the group × layer access table for your flagship into its README
- [ ] Run the GRANT / SHOW GRANTS / REVOKE examples
- [ ] Create the demo table, apply the email column mask, and confirm you (the owner) see masked values
- [ ] Apply the row filter and confirm you only see the allowed rows
- [ ] Tag the table and a column, then find them in `information_schema`
- [ ] Open the Lineage tab on `fact_orders`, click into column lineage, and screenshot it
- [ ] Try the `system.access` queries (or note they're unavailable) and remove the mask and filter
