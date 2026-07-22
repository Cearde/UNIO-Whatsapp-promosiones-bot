const { MongoClient, ObjectId } = require('mongodb');
const { Medico, Medicamento, Cupon } = require('./entidades');

const dbName = process.env.MONGODB_DB_NAME || 'test';

let client;
let clientPromise;

function readBoolEnv(name, defaultValue = false) {
  const rawValue = process.env[name];

  if (rawValue === undefined) {
    return defaultValue;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function readNumberEnv(name) {
  const rawValue = process.env[name];
  if (!rawValue) {
    return undefined;
  }

  const value = Number(rawValue);
  return Number.isNaN(value) ? undefined : value;
}

function getMongoUri() {
  return process.env.MONGODB_URI;
}

function buildMongoOptions(mongoUri) {
  const useSrv = mongoUri.startsWith('mongodb+srv://');
  const ipFamily = readNumberEnv('MONGODB_IP_FAMILY');
  const tlsCAFile = process.env.MONGODB_TLS_CA_FILE;

  const options = {
    maxPoolSize: 20,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 10000,
    tls: readBoolEnv('MONGODB_TLS', useSrv),
    tlsAllowInvalidCertificates: readBoolEnv('MONGODB_TLS_ALLOW_INVALID_CERTIFICATES', false),
    tlsAllowInvalidHostnames: readBoolEnv('MONGODB_TLS_ALLOW_INVALID_HOSTNAMES', false)
  };

  if (ipFamily === 4 || ipFamily === 6) {
    options.family = ipFamily;
  }

  if (tlsCAFile) {
    options.tlsCAFile = tlsCAFile;
  }

  return options;
}

function isTopologyClosedError(error) {
  return (
    error?.name === 'MongoTopologyClosedError' ||
    error?.name === 'MongoNotConnectedError'
  );
}

async function getClient() {
  const mongoUri = getMongoUri();

  if (!mongoUri) {
    throw new Error('MONGODB_URI no esta configurado en las variables de entorno.');
  }

  if (client) {
    return client;
  }

  if (!clientPromise) {
    const mongoOptions = buildMongoOptions(mongoUri);

    const nextClient = new MongoClient(mongoUri, mongoOptions);

    clientPromise = nextClient
      .connect()
      .then(() => {
        client = nextClient;
        return client;
      })
      .catch((error) => {
        clientPromise = null;
        throw error;
      });
  }

  return clientPromise;
}

async function resetClient() {
  if (client) {
    try {
      await client.close();
    } catch (_error) {
      // Ignora errores al cerrar; se creara una nueva conexion.
    }
  }

  client = null;
  clientPromise = null;
}

async function getMedicosCollection() {
  const connectedClient = await getClient();
  return connectedClient.db(dbName).collection('medicos');
}

async function getCuponesCollection() {
  const connectedClient = await getClient();
  return connectedClient.db(dbName).collection('cupones_promocionales');
}

async function getConversacionesCollection() {
  const connectedClient = await getClient();
  return connectedClient.db(dbName).collection('conversaciones_whatsapp');
}

async function getHistorialEntregasCollection() {
  const connectedClient = await getClient();
  return connectedClient.db(dbName).collection('historial_entregas');
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mapMedico(medico) {
  const mapped = Medico.fromMongo(medico);
  return mapped ? mapped.toJSON() : null;
}

function mapMedicamento(medicamento) {
  const mapped = Medicamento.fromMongo(medicamento);
  return mapped ? mapped.toJSON() : null;
}

function mapCupon(cupon) {
  const mapped = Cupon.fromMongo(cupon);
  return mapped ? mapped.toJSON() : null;
}

function mapCuponEntidad(cupon) {
  return Cupon.fromMongo(cupon);
}

function generarCodigoCupon(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';

  for (let i = 0; i < length; i += 1) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }

  return code;
}

function toObjectId(idValue) {
  if (!idValue) {
    return null;
  }

  if (idValue instanceof ObjectId) {
    return idValue;
  }

  if (typeof idValue === 'string' && ObjectId.isValid(idValue)) {
    return new ObjectId(idValue);
  }

  return idValue;
}

function unwrapFindOneAndUpdateResult(result) {
  if (!result) {
    return null;
  }

  // Compatibilidad entre versiones del driver MongoDB.
  if (Object.prototype.hasOwnProperty.call(result, 'value')) {
    return result.value;
  }

  return result;
}

async function buscarMedicoPorTelefono(telefonoMedico) {
  try {
    const medicosCollection = await getMedicosCollection();
    return medicosCollection.findOne({ 'contacto.telefono': telefonoMedico });
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    // Reintenta una vez creando una nueva conexion si App Service cerró la topologia.
    await resetClient();
    const medicosCollection = await getMedicosCollection();
    return medicosCollection.findOne({ 'contacto.telefono': telefonoMedico });
  }
}

async function buscarCuponesPorMedicoYMeds(medicoId, medicamentos) {
  if (!medicoId || !Array.isArray(medicamentos) || medicamentos.length === 0) {
    return [];
  }

  const cuponesCollection = await getCuponesCollection();

  const regexMedicamentos = medicamentos
    .map((nombre) => String(nombre).trim())
    .filter(Boolean)
    .map((nombre) => new RegExp(`^${escapeRegex(nombre)}$`, 'i'));

  if (regexMedicamentos.length === 0) {
    return [];
  }

  try {
    return await cuponesCollection
      .find({
        'medico._id': medicoId,
        'medicamento.nombre_comercial': { $in: regexMedicamentos }
      })
      .toArray();
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getCuponesCollection();

    return retryCollection
      .find({
        'medico._id': medicoId,
        'medicamento.nombre_comercial': { $in: regexMedicamentos }
      })
      .toArray();
  }
}

async function buscarCuponesVigentesPorMedico(medicoId) {
  if (!medicoId) {
    return [];
  }

  const cuponesCollection = await getCuponesCollection();
  const now = new Date();

  const filtro = {
    'medico._id': medicoId,
    cantidad_cupones: { $gt: 0 },
    fecha_vencimiento: { $gte: now }
  };

  try {
    return await cuponesCollection.find(filtro).toArray();
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getCuponesCollection();
    return retryCollection.find(filtro).toArray();
  }
}

async function agregarMensajeConversacion({ telefonoMedico, medicoId, role, content }) {
  if (!telefonoMedico || !role || !content) {
    return;
  }

  const mensaje = {
    role,
    content: String(content),
    createdAt: new Date()
  };

  const filter = { telefonoMedico: String(telefonoMedico) };

  try {
    const conversacionesCollection = await getConversacionesCollection();
    await conversacionesCollection.updateOne(
      filter,
      {
        $setOnInsert: {
          telefonoMedico: String(telefonoMedico),
          createdAt: new Date()
        },
        $set: {
          updatedAt: new Date(),
          medicoId: medicoId || null
        },
        $push: {
          mensajes: {
            $each: [mensaje],
            $slice: -30
          }
        }
      },
      { upsert: true }
    );
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getConversacionesCollection();
    await retryCollection.updateOne(
      filter,
      {
        $setOnInsert: {
          telefonoMedico: String(telefonoMedico),
          createdAt: new Date()
        },
        $set: {
          updatedAt: new Date(),
          medicoId: medicoId || null
        },
        $push: {
          mensajes: {
            $each: [mensaje],
            $slice: -30
          }
        }
      },
      { upsert: true }
    );
  }
}

async function obtenerHistorialConversacion(telefonoMedico, limit = 12) {
  if (!telefonoMedico) {
    return [];
  }

  const filter = { telefonoMedico: String(telefonoMedico) };

  try {
    const conversacionesCollection = await getConversacionesCollection();
    const conversacion = await conversacionesCollection.findOne(
      filter,
      {
        projection: {
          mensajes: { $slice: -Math.max(1, Number(limit) || 12) }
        }
      }
    );

    if (!conversacion?.mensajes || !Array.isArray(conversacion.mensajes)) {
      return [];
    }

    return conversacion.mensajes
      .filter((m) => m?.role && m?.content)
      .map((m) => ({ role: m.role, content: String(m.content) }));
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getConversacionesCollection();
    const conversacion = await retryCollection.findOne(
      filter,
      {
        projection: {
          mensajes: { $slice: -Math.max(1, Number(limit) || 12) }
        }
      }
    );

    if (!conversacion?.mensajes || !Array.isArray(conversacion.mensajes)) {
      return [];
    }

    return conversacion.mensajes
      .filter((m) => m?.role && m?.content)
      .map((m) => ({ role: m.role, content: String(m.content) }));
  }
}

async function obtenerEstadoCanjePendiente(telefonoMedico) {
  if (!telefonoMedico) {
    return null;
  }

  const filter = { telefonoMedico: String(telefonoMedico) };

  try {
    const conversacionesCollection = await getConversacionesCollection();
    const conversacion = await conversacionesCollection.findOne(filter, {
      projection: { pendingCanje: 1 }
    });

    return conversacion?.pendingCanje || null;
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getConversacionesCollection();
    const conversacion = await retryCollection.findOne(filter, {
      projection: { pendingCanje: 1 }
    });

    return conversacion?.pendingCanje || null;
  }
}

async function setEstadoCanjePendiente({ telefonoMedico, medicoId, opciones }) {
  if (!telefonoMedico || !Array.isArray(opciones) || opciones.length === 0) {
    return;
  }

  const filter = { telefonoMedico: String(telefonoMedico) };
  const pendingCanje = {
    medicoId: medicoId || null,
    opciones: opciones.map((o) => ({
      cuponId: String(o.cuponId),
      medicamento: String(o.medicamento || '')
    })),
    createdAt: new Date()
  };

  try {
    const conversacionesCollection = await getConversacionesCollection();
    await conversacionesCollection.updateOne(
      filter,
      {
        $setOnInsert: {
          telefonoMedico: String(telefonoMedico),
          createdAt: new Date()
        },
        $set: {
          updatedAt: new Date(),
          pendingCanje
        }
      },
      { upsert: true }
    );
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getConversacionesCollection();
    await retryCollection.updateOne(
      filter,
      {
        $setOnInsert: {
          telefonoMedico: String(telefonoMedico),
          createdAt: new Date()
        },
        $set: {
          updatedAt: new Date(),
          pendingCanje
        }
      },
      { upsert: true }
    );
  }
}

async function limpiarEstadoCanjePendiente(telefonoMedico) {
  if (!telefonoMedico) {
    return;
  }

  const filter = { telefonoMedico: String(telefonoMedico) };

  try {
    const conversacionesCollection = await getConversacionesCollection();
    await conversacionesCollection.updateOne(filter, {
      $unset: { pendingCanje: '' },
      $set: { updatedAt: new Date() }
    });
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCollection = await getConversacionesCollection();
    await retryCollection.updateOne(filter, {
      $unset: { pendingCanje: '' },
      $set: { updatedAt: new Date() }
    });
  }
}

async function entregarCupon({ cuponId, medicoId, medico, telefonoMedico, textoSolicitud }) {
  const normalizedCuponId = toObjectId(cuponId);
  const normalizedMedicoId = toObjectId(medicoId);

  if (!normalizedCuponId || !normalizedMedicoId) {
    return {
      ok: false,
      reason: 'parametros_invalidos'
    };
  }

  const now = new Date();
  const codigo = generarCodigoCupon(6);

  const filtro = {
    _id: normalizedCuponId,
    'medico._id': { $in: [normalizedMedicoId, String(normalizedMedicoId)] },
    cantidad_cupones: { $gt: 0 },
    fecha_vencimiento: { $gte: now }
  };

  const update = {
    $inc: { cantidad_cupones: -1 },
    $set: { updatedAt: now }
  };

  try {
    const cuponesCollection = await getCuponesCollection();
    const historialCollection = await getHistorialEntregasCollection();

    const updateResult = await cuponesCollection.findOneAndUpdate(
      filtro,
      update,
      { returnDocument: 'after' }
    );

    const cuponActualizado = unwrapFindOneAndUpdateResult(updateResult);

    if (!cuponActualizado) {
      return {
        ok: false,
        reason: 'sin_stock_o_vencido'
      };
    }

    await historialCollection.insertOne({
      codigo,
      cuponId: cuponActualizado._id,
      medicoId: normalizedMedicoId,
      medico: medico || cuponActualizado.medico || null,
      telefonoMedico: String(telefonoMedico || ''),
      medicamento: cuponActualizado.medicamento || null,
      porcentaje_descuento: cuponActualizado.porcentaje_descuento || null,
      fecha_vencimiento: cuponActualizado.fecha_vencimiento || null,
      textoSolicitud: textoSolicitud ? String(textoSolicitud) : '',
      createdAt: now,
      estado: 'entregado'
    });

    return {
      ok: true,
      codigo,
      cupon: cuponActualizado
    };
  } catch (error) {
    if (!isTopologyClosedError(error)) {
      throw error;
    }

    await resetClient();
    const retryCuponesCollection = await getCuponesCollection();
    const retryHistorialCollection = await getHistorialEntregasCollection();

    const updateResult = await retryCuponesCollection.findOneAndUpdate(
      filtro,
      update,
      { returnDocument: 'after' }
    );

    const cuponActualizado = unwrapFindOneAndUpdateResult(updateResult);

    if (!cuponActualizado) {
      return {
        ok: false,
        reason: 'sin_stock_o_vencido'
      };
    }

    await retryHistorialCollection.insertOne({
      codigo,
      cuponId: cuponActualizado._id,
      medicoId: normalizedMedicoId,
      medico: medico || cuponActualizado.medico || null,
      telefonoMedico: String(telefonoMedico || ''),
      medicamento: cuponActualizado.medicamento || null,
      porcentaje_descuento: cuponActualizado.porcentaje_descuento || null,
      fecha_vencimiento: cuponActualizado.fecha_vencimiento || null,
      textoSolicitud: textoSolicitud ? String(textoSolicitud) : '',
      createdAt: now,
      estado: 'entregado'
    });

    return {
      ok: true,
      codigo,
      cupon: cuponActualizado
    };
  }
}

module.exports = {
  buscarMedicoPorTelefono,
  buscarCuponesPorMedicoYMeds,
  buscarCuponesVigentesPorMedico,
  entregarCupon,
  agregarMensajeConversacion,
  obtenerHistorialConversacion,
  obtenerEstadoCanjePendiente,
  setEstadoCanjePendiente,
  limpiarEstadoCanjePendiente,
  mapMedico,
  mapMedicamento,
  mapCupon,
  mapCuponEntidad
};
