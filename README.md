# Tool Inventory

Find any tool: which bag it is in, and which house that bag is in. Every tool and bag has a photo, a code, and a QR
sticker you can print. Forked from [Bag Inventory](https://github.com/alexjpaz-incubator/bag-inventory) on 2026-12-24, with its own database and photos.

## What's in it

- **Camera button**: hold a tool steady in front of it and its page opens, or tap to take the picture. A tool it doesn't know gets a new entry with a name, icon and tags. The same camera reads the QR stickers.
- **Tools and bags**, two tabs on the home page, for both houses or one. Search covers names, codes, bags, places, notes and tags. Rooms, tags and "Not in a bag" are under **Filter**.
- **Where a tool is**: in a bag, or on its own in a house and room. A tool in a bag is wherever the bag is, so moving the bag to the other house moves everything in it. Taken out, it stays in that house and room.
- **Filling a bag**: tick tools from a list, scan them in one after another, or photograph new ones into it.
- **Icons**: picked from the tool's name; tap one to choose another.
- **Labels**: a sheet of stickers with QR code, icon, name, code and bag. It starts with everything that has no sticker yet, skips the stickers you already used, and remembers where the sheet left off.
- **Bulk add**: take a few pictures of each tool in turn, or upload a batch, then print their labels.
- **Houses and rooms**: rename one and everything in it follows. They start as "House 1" and "House 2".
- **Activity log** on every tool and bag.
- **Installable PWA**; what you opened before stays readable offline. Changes need a connection.

Left out of the fork: activities, lists, reminders, archive, duplicates and bulk edit.

## Labels

`SHEETS` in `public/labels.js` has the paper: Avery 5160 (1 × 2⅝ in), 5167 (½ × 1¾ in) and 5163 (2 × 4 in), all US Letter. To add one, measure from the paper's top left corner; `test/labels.test.mjs` checks that it fits. The browser prints the page itself (`@page` in `styles.css`), at 100% and without margins.

A QR code holds the app's address and `/t/<code>` for a tool or `/b/<code>` for a bag, so stickers stop working if the address changes.

## Icons

`public/tool-icons.js` has the tool icons and the words that pick them. Most are [Material Design Icons](https://pictogrammers.com) (Apache 2.0); the file says which were drawn for this app.

## Pattern matching

`src/vision.js`, as in the bag app: `embeddinggemma-2` fingerprints each tool photo to shortlist look-alikes, and `gemma-4-26b-a4b-it` compares the photos side by side and names new tools. Two copies of the same tool may be confused; the QR sticker tells them apart. If Workers AI is down or over the daily allowance, photos still save.

## Stack

Cloudflare Workers, D1 (`tool-inventory`), R2 (`tool-inventory-photos`) and Workers AI. The front end is plain HTML/CSS/JS in `public/`, no build step.

```
src/worker.js       API, QR codes, photo serving
src/activity.js     activity log
src/vision.js       photo matching and names
public/app.js       pages: home, tool, bag, bulk add, names
public/labels.js    sticker sheets
public/tool-icons.js, icons.js, tags.js (houses, rooms, colors)
public/camera.js, capture.js, photo-queue.js
```

## Run and deploy

`npm install`, `npm run dev` (http://localhost:8787), `npm test`. Local dev has no Workers AI; tests use a stand-in (`test/worker.js`).

A merge to `main` deploys it (`.github/workflows/app.yml`). Cloudflare Access is the only sign-in: without it anyone with the address could read and change everything.
