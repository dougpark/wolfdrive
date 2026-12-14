# Geneology
- manage the family tree and ancestral relationships
- not files based like other WolfDrive modules

# Data
- seed data for initial family tree and relationships
- /data-prod/geneology/Family_Tree_data.csv

# Database
- in sqlite
- based on seed data
- what is important in a genealogy database
- family members and their attributes (name, birth date, death date, etc.)
- relationships between family members (parent-child, spouse, sibling, etc.)
- stories and events linked to family members

# UI
##Manage page
  - view and edit family tree
  - add new family members
  - define relationships between members
  - list view
  - person editor view

## Story editor
  - Story Column
  - Markdown editor with attachments
  - Supports linking stories to family members
  - see the page editor feature from /mnt/world/Production/Projects/park_hill/parkhillfw
  - we will have to modify the Cloudflare D1 and R2 functionality for database and storage interactions

  ## Timeline view
  - A sample timeline view. The first iteration is found at: /data-prod/geneology/Family_Tree_explorer.html

  ## Tree view
  - Visual representation of family tree
  - Allows navigation through different generations
  - Supports expanding and collapsing branches

  ## Additional views in the future

# Import / Export (Future project, not this phase)
- support standard genealogy file formats (e.g., GEDCOM) for import and export