import mongoose from 'mongoose'

// A final inspection (FI) booking with the customer's QA team (Ankit, 21 Dec 2026). Tradio admins pick the styles, a date
// and a time; the app fills the customer's Inspection Request form and writes the email draft (routes/qcBookings.js).
// Each line is one style at one factory, as the form has it, with the values as they were sent.
const lineSchema = new mongoose.Schema({
  orderId:        { type: String, required: true },
  mfrId:          { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  factoryName:    { type: String, default: '', maxlength: 200 },
  factoryAddress: { type: String, default: '', maxlength: 600 },
  factoryPhone:   { type: String, default: '', maxlength: 40 },
  poNumber:       { type: String, default: '', maxlength: 60 },
  styleNumber:    { type: String, default: '', maxlength: 60 },
  description:    { type: String, default: '', maxlength: 200 },
  orderQty:       { type: Number, default: null, min: 0 },
  offeredQty:     { type: Number, default: null, min: 0 },
  ppSample:       { type: String, default: '', maxlength: 40 },
  fpt:            { type: String, default: '', maxlength: 40 },
  gpt:            { type: String, default: '', maxlength: 40 },
  trimCard:       { type: String, default: '', maxlength: 40 },
  bkStatus:       { type: String, default: '', maxlength: 80 },
  remarks:        { type: String, default: '', maxlength: 500 },
}, { _id: false })

const qcBookingSchema = new mongoose.Schema({
  buyerId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  slotDate:  { type: String, required: true },   // YYYY-MM-DD
  slotTime:  { type: String, required: true },   // HH:MM, 24 hour
  lines:     { type: [lineSchema], default: [] },
  to:        { type: [String], default: [] },
  cc:        { type: [String], default: [] },
  subject:   { type: String, default: '', maxlength: 300 },
  body:      { type: String, default: '', maxlength: 5000 },
  status:    { type: String, enum: ['booked', 'cancelled'], default: 'booked' },
  createdBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByName: { type: String, default: '' },
  cancelledAt:   { type: Date, default: null },
  cancelledByName: { type: String, default: '' },
}, { timestamps: true })

qcBookingSchema.index({ buyerId: 1, createdAt: -1 })
qcBookingSchema.index({ 'lines.orderId': 1 })

export const QcBooking = mongoose.model('QcBooking', qcBookingSchema)

// Who a customer's booking emails go to (Ankit chose a saved list per customer). Pre-filled on every booking, editable
// there; each booking that is sent saves its own list back here. The factory's address is added per booking, not kept.
const qcContactsSchema = new mongoose.Schema({
  buyerId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  to:        { type: [String], default: [] },
  cc:        { type: [String], default: [] },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true })

export const QcBookingContacts = mongoose.model('QcBookingContacts', qcContactsSchema)
