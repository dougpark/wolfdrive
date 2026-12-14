# Export Genealogy

## Goal
- the goal is to create a local just command to export the genealogy archive file and copy it to a partner project then deploy it to the public server.

## Partner project 
- there is a company project that hosts the exported genealogy archive. 
- {project}=/home/dougpark/world/Production/Projects/family

# Partner project Data import file
- {project}/data/family-archive.html

# Partner project justfile deploy command
- {project}/just deploy

# Local create a local project .justfile entry
- just deploy-genealogy
- create a local 'Export Archive' html file
- copy file to {project}/data/family-archive.html
- run {project}/just deploy