function toStringId(value) {
  if (!value) {
    return null;
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value.toHexString === 'function') {
    return value.toHexString();
  }

  return String(value);
}

function toNumberOrNull(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return value;
  }

  if (typeof value.toString === 'function') {
    const parsed = Number(value.toString());
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

function formatDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString();
}

class Medico {
  constructor({
    id,
    nombre,
    apellido,
    especialidades,
    licenciaMedica,
    contacto,
    activo
  }) {
    this.id = id;
    this.nombre = nombre;
    this.apellido = apellido;
    this.especialidades = especialidades;
    this.licenciaMedica = licenciaMedica;
    this.contacto = contacto;
    this.activo = activo;
  }

  static fromMongo(doc) {
    if (!doc) {
      return null;
    }

    return new Medico({
      id: toStringId(doc._id),
      nombre: doc.nombre || '',
      apellido: doc.apellido || '',
      especialidades: Array.isArray(doc.especialidades)
        ? doc.especialidades.map((id) => String(id))
        : [],
      licenciaMedica: doc.licencia_medica || '',
      contacto: {
        email: doc.contacto?.email || '',
        telefono: doc.contacto?.telefono || ''
      },
      activo: Boolean(doc.activo)
    });
  }

  get nombreCompleto() {
    return `${this.nombre} ${this.apellido}`.trim();
  }

  toJSON() {
    return {
      id: this.id,
      nombre: this.nombre,
      apellido: this.apellido,
      especialidades: this.especialidades,
      licenciaMedica: this.licenciaMedica,
      contacto: this.contacto,
      activo: this.activo
    };
  }
}

class Medicamento {
  constructor({
    id,
    nombreComercial,
    principioActivo,
    laboratorio,
    presentacion,
    activo
  }) {
    this.id = id;
    this.nombreComercial = nombreComercial;
    this.principioActivo = principioActivo;
    this.laboratorio = laboratorio;
    this.presentacion = presentacion;
    this.activo = activo;
  }

  static fromMongo(doc) {
    if (!doc) {
      return null;
    }

    return new Medicamento({
      id: toStringId(doc._id),
      nombreComercial: doc.nombre_comercial || '',
      principioActivo: doc.principio_activo || '',
      laboratorio: doc.laboratorio || '',
      presentacion: doc.presentacion || '',
      activo: Boolean(doc.activo)
    });
  }

  toJSON() {
    return {
      id: this.id,
      nombreComercial: this.nombreComercial,
      principioActivo: this.principioActivo,
      laboratorio: this.laboratorio,
      presentacion: this.presentacion,
      activo: this.activo
    };
  }
}

class Cupon {
  constructor({
    id,
    medicamento,
    medico,
    cantidadCupones,
    porcentajeDescuento,
    fechaVencimiento
  }) {
    this.id = id;
    this.medicamento = medicamento;
    this.medico = medico;
    this.cantidadCupones = cantidadCupones;
    this.porcentajeDescuento = porcentajeDescuento;
    this.fechaVencimiento = fechaVencimiento;
  }

  static fromMongo(doc) {
    if (!doc) {
      return null;
    }

    return new Cupon({
      id: toStringId(doc._id),
      medicamento: Medicamento.fromMongo(doc.medicamento),
      medico: Medico.fromMongo(doc.medico),
      cantidadCupones: Number(doc.cantidad_cupones || 0),
      porcentajeDescuento: toNumberOrNull(doc.porcentaje_descuento),
      fechaVencimiento: formatDate(doc.fecha_vencimiento)
    });
  }

  toWhatsAppText() {
    const medicamento = this.medicamento?.nombreComercial || 'Medicamento';
    const descuento = this.porcentajeDescuento !== null ? `${this.porcentajeDescuento}%` : 'N/D';
    const cantidad = this.cantidadCupones;
    const vence = this.fechaVencimiento ? this.fechaVencimiento.slice(0, 10) : 'N/D';

    return `- ${medicamento}: ${descuento} de descuento, ${cantidad} cupon(es), vence ${vence}`;
  }

  static construirMensajeLista(cupones) {
    if (!Array.isArray(cupones) || cupones.length === 0) {
      return 'No se encontraron cupones vigentes para los medicamentos solicitados.';
    }

    const lineas = ['Estos son tus cupones promocionales disponibles:'];
    for (const cupon of cupones) {
      lineas.push(cupon.toWhatsAppText());
    }

    return lineas.join('\n');
  }

  toJSON() {
    return {
      id: this.id,
      medicamento: this.medicamento ? this.medicamento.toJSON() : null,
      medico: this.medico ? this.medico.toJSON() : null,
      cantidadCupones: this.cantidadCupones,
      porcentajeDescuento: this.porcentajeDescuento,
      fechaVencimiento: this.fechaVencimiento
    };
  }
}

module.exports = {
  Medico,
  Medicamento,
  Cupon
};
