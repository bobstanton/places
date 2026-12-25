### How to include places in a map

### Query notes with [VaultQuery](https://community.obsidian.md/plugins/vaultquery)

~~~places
query: SELECT * FROM places WHERE path LIKE '%Scranton%'
~~~

For Dataview queries, use `dataview`.

### List notes or coordinates

~~~places
places:
  - [[Alfredos Pizza Cafe]]
  - [[Poor Richards]]
  - location: 41.408, -75.662
    name: Dunder Mifflin Scranton
    icon: 🏢
  - location: 41.573000, -75.501000
    name: Schrute Farms
    icon: 🚜
~~~

### Use the current note's location

~~~yaml
---
Location: 41.408, -75.662
icon: 🏢
---
~~~

Set `Location` in frontmatter and omit other sources from the map block.

~~~places

~~~
