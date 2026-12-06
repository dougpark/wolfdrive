# categories
- replace folder tags with categories
- categories are not tags

## Existing hard coded Categories
- Photos
- Videos
- Books
- Documents
- Music
- Movies
- TV Shows
- Games
- Software

## Current Problems
- currently the UI picks an item for a categroy based on its file or mime type
- this can lead to incorrect categorization if the file type does not match the intended category
- there is no way for users to manually correct the category of an item
- categories are limited to the predefined list and cannot be customized
- Ex. not all pdf files are documents, some are books
- Ex. not all video files are home movies, some are movies and some TV shows.


## Proposed Solutions
- instead of folder tags, use categories that can be manually assigned and customized by the user
- assign these categories at Folder Scan to each of the files found in that folder
- allow users to manually change the category of any file, that survives subsequent folder scans
- provide an interface for users to create and manage custom categories
- should a file be only assigned 1 category at a time, or can it belong to multiple categories? i like the idea of a single category per file for simplicity and clarity but it may limit flexibility for files that logically belong to more than one category.

## 3 ways to assign categories
- Assign categories to files based on their folder location at scan time
- Assign categories to files based on user-defined rules for file types
- Allow users to manually assign categories to individual files

# UI - Manage Categories
- create a new UI menu option in the left Column - Manage Categories
- this menu should allow users to view, create, edit, merge and delete categories
- assign categories to file types based on user-defined rules

## Default category view filters
- Edit a category in Manage Categories to save an optional default view filter using the same syntax as file search.
- For example, `-path:"/Attachments/" AND -path:"/images/"` excludes paths containing those folder names. Path matching is a substring match; use the actual folder names and separators in your library.
- In a category view, click the filter icon next to the search box to show or hide the default filter bar, where you can pause/resume the filter or choose Edit filter to change it. The filter is enabled again when you return to the view.
- The default and the search box are combined with AND. The filter affects the displayed list, matching count, and select-all batch actions, not the underlying files or category assignments.

# UI Settings - Storage & Media Directories
- allow users to set default categories for specific scanned folders
- assign default categories to specific folders
- on scan for any files that do not have a category assigned, apply the default category for their folder if one exists
- remove existing Folder Tags functionality

# UI - Main Left Column
- replace existing hard coded filters by dynamic category filters based on user-defined categories
## Keep other defined links intact
-- Homelab Status
-- Projects
-- Research
-- Files
## Replace these with dynamic category filters based on user-defined categories
- Photos
- Videos
- Books
- Documents
- Music
- Movies
- TV Shows
- Games
- Software

- when a user clicks on a filter it should only show files that belong to the selected category