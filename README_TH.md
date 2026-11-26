# EMK Backing Track Studio — ชุดเริ่มต้นสำหรับพัฒนาต่อ

โปรเจกต์ Web App สำหรับจัดการคลังเพลง EMK และเตรียม Backing Track สำหรับเล่นกีตาร์ ทำงานแบบ Local-first โดยไฟล์เพลงเก็บอยู่ใน Browser ของเครื่องผู้ใช้

## วิธีเปิดใช้งาน

1. ติดตั้ง Node.js รุ่น 20 ขึ้นไป
2. แตก ZIP
3. เปิดโฟลเดอร์ `emk-backing-track-studio` ใน Cursor หรือ VS Code
4. เปิด Terminal ในโฟลเดอร์โปรเจกต์ แล้วรัน:

```bash
npm install
npm run dev
```

5. เปิด URL ที่ Vite แสดง โดยปกติคือ `http://localhost:5173`

## ความสามารถที่ใส่มาแล้ว

- เลือกไฟล์ EMK หลายไฟล์ หรือเลือกทั้งโฟลเดอร์ที่มีไฟล์ EMK
- ใช้ชื่อไฟล์ที่ตัดนามสกุล `.emk` เป็น File Code
- ถ้า File Code ซ้ำ จะเขียนทับข้อมูลเพลงและ Track เดิม โดยคง Song ID และข้อมูลคอร์ดที่แก้ไว้
- ถอดรหัส EMK ผ่าน `@karaplay/file-coder`
- อ่านชื่อเพลง / ศิลปินจาก Song Info เมื่อข้อมูลในไฟล์และ Decoder รองรับ
- อ่าน MIDI เพื่อหา Tempo, Duration, Track และประเมิน Key เบื้องต้น
- บันทึกเพลงใน IndexedDB ของ Browser
- Mixer แยก Track และสร้าง Group ตามประเภทเครื่องดนตรี
- อัปโหลด SoundFont `.sf2` / `.sf3` แล้วเล่น MIDI ผ่าน SpessaSynth
- วิเคราะห์คอร์ดเบื้องต้นจากโน้ต MIDI
- เพิ่ม / แก้ไข / ลบคอร์ดเอง
- นำเข้าคอร์ดจาก JSON หรือ CSV
- ปรับ Key สำหรับเสียง MIDI ก่อนเริ่มเล่น และปรับ Tempo ระหว่างเล่น
- มีไฟล์ SVG Logo และ Pattern พร้อม CSS Responsive Dark Studio UI

## รูปแบบนำเข้าคอร์ด

JSON:

```json
[
  { "tick": 0, "symbol": "G" },
  { "tick": 1920, "symbol": "D" },
  { "tick": 3840, "symbol": "Em" }
]
```

CSV:

```csv
tick,symbol
0,G
1920,D
3840,Em
```

## ข้อจำกัดที่ต้องทำต่อก่อนใช้งานจริงบนเวที

- ต้องทดสอบ Decoder กับไฟล์ EMK จริงของคุณ เพื่อยืนยันชื่อฟิลด์ Metadata, MIDI payload, LYR และ CUR
- ขณะนี้อ่าน LYR เป็นข้อความดิบเพื่อ Preview ยังไม่ได้ทำ Parser CUR/LYR แบบละเอียดระดับพยางค์ จึงยังไม่ใช่ Lyrics Cursor ที่ Sync สมบูรณ์
- การวิเคราะห์คอร์ดเป็น Heuristic จาก MIDI ไม่ใช่ AI ที่รับประกันความถูกต้อง ต้องตรวจและแก้ไขเอง
- Mixer มี Track/Group UI และส่ง Volume ผ่าน MIDI Channel CC7 แต่หากหลาย Track ใช้ Channel เดียวกัน อาจควบคุมแยกกันไม่ได้ ต้องพัฒนา Track-aware routing ต่อ
- การปรับ Key ใช้กับ MIDI ที่โหลดเข้า Sequencer โดยไม่แก้ไฟล์ต้นฉบับ แต่ต้องทดสอบกับไฟล์จริง โดยเฉพาะ Drum, Pitch Bend และ SysEx
- ยังไม่มีระบบ Backup/Restore คลังเพลง หากล้างข้อมูลเว็บไซต์ใน Browser ข้อมูล IndexedDB อาจหายได้

## โครงสร้างไฟล์สำคัญ

- `src/App.tsx` — หน้าจอหลักและ Workflow
- `src/lib/emk.ts` — EMK Decoder Adapter และ Metadata Extraction
- `src/lib/audio.ts` — SpessaSynth Playback Adapter
- `src/lib/chords.ts` — วิเคราะห์และ Transpose คอร์ด
- `src/lib/db.ts` — IndexedDB Schema
- `src/styles.css` — Design System และ Responsive UI
- `public/assets/` — SVG Assets
- `CURSOR_TASKS.md` — งานต่อเนื่องสำหรับ Cursor Agent
- `docs/architecture.md` — Architecture Notes

**แนะนำ:** เปิดด้วย Cursor แล้วให้ Agent อ่าน `README_TH.md`, `README.md` และ `CURSOR_TASKS.md` ก่อนเริ่มแก้ไขโค้ด จากนั้นนำไฟล์ EMK ตัวอย่าง 2–5 เพลงมาใช้ทดสอบ Decoder และ Timing จริง
