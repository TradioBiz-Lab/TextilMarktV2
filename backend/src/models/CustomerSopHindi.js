import mongoose from 'mongoose'

// The Hindi copy of a customer's SOP (models/CustomerSop.js), for the factory floor. Kept as its own record because two
// PDFs of up to 8 MB each would not fit in one MongoDB document. One per customer; it is removed when the English SOP is
// replaced, because it was a translation of the old one. Kriyaa and Ask the SOP answer from the English words.
const customerSopHindiSchema = new mongoose.Schema({
  buyerId:        { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  fileName:       { type: String, default: '', maxlength: 300 },
  // The PDF: in Zoho Catalyst Stratus when the server keeps files there (`storage`, see lib/fileStore.js), else in the
  // database (`dataUrl`). One kept in the database moves to Stratus the first time it is opened on such a server.
  dataUrl:        { type: String, default: null },
  storage:        { type: new mongoose.Schema({ driver: String, bucket: String, key: String }, { _id: false }), default: null },
  mimeType:       { type: String, default: 'application/pdf' },
  uploadedBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  uploadedByName: { type: String, default: '' },
}, { timestamps: true })

customerSopHindiSchema.index({ buyerId: 1 }, { unique: true })

export const CustomerSopHindi = mongoose.model('CustomerSopHindi', customerSopHindiSchema)
