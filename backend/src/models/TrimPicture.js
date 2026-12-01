import mongoose from 'mongoose'

// One picture of a trim (a main label, the hang tag, a snap, the polybag print), kept once however many styles show it:
// `hash` is the SHA-256 of its bytes, so the same picture put on another style finds this record instead of making a
// second copy. A bill of materials line points here (Order.bom.items[].pictureId). The bytes go through the file store
// (lib/fileStore.js): `storage` when a driver keeps them (Stratus on Live), `dataUrl` when the database does. A record
// still holding `dataUrl` while a driver is on is moved to the driver the next time it is read (lib/trimPictures.js).
const trimPictureSchema = new mongoose.Schema({
  hash:     { type: String, required: true },
  mimeType: { type: String, required: true },
  size:     { type: Number, default: 0 },
  dataUrl:  { type: String, default: null },
  storage:  { type: new mongoose.Schema({ driver: String, bucket: String, key: String }, { _id: false }), default: null },
}, { timestamps: true })
trimPictureSchema.index({ hash: 1 }, { unique: true })

export const TrimPicture = mongoose.model('TrimPicture', trimPictureSchema)
