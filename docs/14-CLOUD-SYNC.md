# ☁️ Velvet Cloud Sync — Setup Guide (bina account ke)

## Ye kya hai?
Ab aapka Sara data (members, candidates, tracker, queens, BMS, portal sab)
**automatically cloud pe save** hota hai aur **har device + har tab pe same**
rehta hai — **koi import/export nahi, koi account nahi**.

- Data pehle jaisa hi IndexedDB mein save hota hai (offline bhi sab chalta hai).
- Har write ke ~2 second baad data cloud pe chala jata hai.
- Har 8 second mein doosre devices/tabs ke changes auto aate hain.
- Internet na ho to kuch nahi tootta — local data waisa hi chalta rehta hai.

## One-Time Setup (sirf 2 minute)
1. `gateway.html` kholo → **Ahtisham** login karo.
2. **🎛️ Master Control** kholo → **☁️ Cloud Sync** tab.
3. **⚡ Create Cloud Database** dabao (koi account nahi banana padta —
   ye free jsonblob.com storage use karta hai).
4. Jo **config line** ban jaye (3 lines ka chhota sa JavaScript block) usay
   **Copy Config** se copy karo.
5. `velvet-cloud-config.js` file kholo → paste kar do:
   ```js
   window.VELVET_CLOUD_CONFIG = {
     base: "https://jsonblob.com/api/jsonBlob/",
     data: "1234567890abcdef1234",
     media: "fedcba0987654321fedc"
   };
   ```
6. Ye file GitHub pe push kar do — **BAS!**

## Uske baad
- Har device pe jo bhi change hoga (kisi bhi module mein) cloud pe
  auto-save + auto-sync hota rahega.
- Master Control ke Cloud tab mein **⬆️ Upload Now** / **⬇️ Download From Cloud**
  manual buttons bhi hain (zaroorat pade to).
- GitHub pe deploy karte waqt ye files zaroor push karna:
  `velvet-cloud-config.js`, `velvet-core.js`, aur saari HTML files.

## Important
- `velvet-cloud-config.js` **sab devices ke liye same honi chahiye** —
  isi liye GitHub pe push karna zaroori hai.
- Pehli dafa setup ke baad **⬆️ Upload Now** ek dafa daba do taake
  aapka existing data cloud pe chala jaye.
- Data cloud pe JSON blobs mein hota hai (private-ish: ID guess nahi ho sakti),
  phir bhi **sensitive data ka dhyan rakhein**.
- Agar kabhi cloud reset karna ho: Master Control → Cloud Sync →
  **Create Cloud Database** dobara (nayi IDs bana kar config update kar dena).
