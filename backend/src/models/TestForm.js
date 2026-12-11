import mongoose from 'mongoose'

// A customer's blank test form (Ankit, 11 Dec 2026): the lab's FPT / GPT requisition form, a testing protocol, anything the
// factory fills in or reads before sending a sample for testing. Kept once per customer and listed in the Test Reports
// folder of every one of its styles, for download. Read by the same people as the customer's SOP (routes/sops.js
// `maySee`); Tradio's admins add and remove them. The file is in the file store (`storage`) or the database (`dataUrl`).
const testFormSchema = new mongoose.Schema({
  buyerId:        { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name:           { type: String, required: true, trim: true, maxlength: 200 },
  fileName:       { type: String, required: true, trim: true, maxlength: 300 },
  mimeType:       { type: String, required: true },
  fileSize:       { type: Number, default: null },
  dataUrl:        { type: String, default: null },
  storage:        { type: new mongoose.Schema({ driver: String, bucket: String, key: String }, { _id: false }), default: null },
  uploadedBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  uploadedByName: { type: String, default: '' },
}, { timestamps: true })

testFormSchema.index({ buyerId: 1 })

export const TestForm = mongoose.model('TestForm', testFormSchema)
