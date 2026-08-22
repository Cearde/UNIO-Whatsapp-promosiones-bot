function normalizeApiList(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (!payload || typeof payload !== 'object') {
    return [];
  }

  if (Array.isArray(payload.data)) {
    return payload.data;
  }

  if (Array.isArray(payload.promociones)) {
    return payload.promociones;
  }

  if (Array.isArray(payload.muestras)) {
    return payload.muestras;
  }

  if (Array.isArray(payload.result)) {
    return payload.result;
  }

  if (Array.isArray(payload.products)) {
    return payload.products;
  }

  return [];
}

function buildQueryString(params = {}) {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') {
      return;
    }

    if (Array.isArray(value)) {
      value.forEach((item) => searchParams.append(key, String(item)));
      return;
    }

    searchParams.append(key, String(value));
  });

  const query = searchParams.toString();
  return query ? `?${query}` : '';
}

function resolveApiUrl(apiUrl, params = {}) {
  if (!apiUrl) {
    return apiUrl;
  }

  const { medicoId } = params;
  if (!medicoId) {
    return apiUrl;
  }

  if (apiUrl.includes('{medicoId}') || apiUrl.includes(':medicoId')) {
    return apiUrl.replace('{medicoId}', String(medicoId)).replace(':medicoId', String(medicoId));
  }

  const normalizedBase = apiUrl.endsWith('/') ? apiUrl.slice(0, -1) : apiUrl;
  const baseWithoutApi = normalizedBase.replace(/\/api$/i, '');
  return `${baseWithoutApi}/api/codigospromocionales/medico/${encodeURIComponent(String(medicoId))}/vigentes`;
}

async function fetchJsonFromApi(apiUrl, params = {}, timeoutMs = 10000, includeQuery = true) {
  if (!apiUrl) {
    return [];
  }

  const resolvedUrl = resolveApiUrl(apiUrl, params);
  const url = new URL(resolvedUrl);

  if (includeQuery) {
    const query = buildQueryString(params);
    url.search = query;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`API error: ${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return await response.json();
    }

    return await response.text();
  } catch (error) {
    console.warn(`Fallo consultando API: ${url.toString()}`, error?.message || error);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function normalizePromotionFromApi(item, medicoId) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const rawId = item.id || item._id || item.cuponId || item.cupon_id;
  const medicamento = item.medicamento || item.medicamentoInfo || {};
  const medico = item.medico || {
    id: medicoId,
    _id: medicoId,
    nombre: '',
    apellido: '',
    especialidades: [],
    licenciaMedica: '',
    contacto: {},
    activo: true
  };

  const medicamentoId = medicamento.id || medicamento._id || null;
  const medicamentoNombre =
    medicamento.nombre_comercial ||
    medicamento.nombreComercial ||
    medicamento.nombre ||
    item.nombre_comercial ||
    item.nombreComercial ||
    'Medicamento';

  const medicoIdFromApi = medico.id || medico._id || medicoId;
  const medicoNombre = medico.nombre || '';
  const medicoApellido = medico.apellido || '';
  const medicoActivo = typeof medico.activo === 'boolean' ? medico.activo : true;

  const normalizedMedico = {
    _id: medicoIdFromApi,
    id: medicoIdFromApi,
    nombre: medicoNombre,
    apellido: medicoApellido,
    especialidades: Array.isArray(medico.especialidades) ? medico.especialidades : [],
    licencia_medica: medico.licenciaMedica || medico.licencia_medica || '',
    contacto: {
      email: medico.contacto?.email || medico.email || '',
      telefono: medico.contacto?.telefono || medico.telefono || ''
    },
    activo: medicoActivo
  };

  const normalizedMedicamento = {
    _id: medicamentoId,
    id: medicamentoId,
    nombre_comercial: medicamentoNombre,
    nombreComercial: medicamentoNombre,
    principio_activo: medicamento.principio_activo || medicamento.principioActivo || '',
    principioActivo: medicamento.principio_activo || medicamento.principioActivo || '',
    laboratorio: medicamento.laboratorio || '',
    presentacion: medicamento.presentacion || '',
    activo: typeof medicamento.activo === 'boolean' ? medicamento.activo : true
  };

  return {
    _id: rawId,
    id: rawId,
    medico: normalizedMedico,
    medicamento: normalizedMedicamento,
    cantidad_cupones: Number(item.cantidadCupones ?? item.cantidad_cupones ?? item.stock ?? 0),
    cantidadCupones: Number(item.cantidadCupones ?? item.cantidad_cupones ?? item.stock ?? 0),
    porcentaje_descuento: Number(item.porcentajeDescuento ?? item.porcentaje_descuento ?? item.descuento ?? 0),
    porcentajeDescuento: Number(item.porcentajeDescuento ?? item.porcentaje_descuento ?? item.descuento ?? 0),
    fecha_vencimiento: item.fechaVencimiento || item.fecha_vencimiento || item.vence || item.fecha_vigencia,
    fechaVencimiento: item.fechaVencimiento || item.fecha_vencimiento || item.vence || item.fecha_vigencia,
    ...item
  };
}

function normalizeSampleFromApi(item) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const nombre = item.nombre || item.nombre_muestra || item.muestra || item.titulo || 'Muestra médica';
  const descripcion = item.descripcion || item.detalles || item.info || '';

  return {
    _id: item._id || item.id || item.codigo || null,
    nombre,
    descripcion,
    medicamento: item.medicamento || item.producto || null,
    cantidad: item.cantidad ?? item.stock ?? null,
    disponible: item.disponible ?? item.activo ?? true,
    ...item
  };
}

async function buscarMedicoPorTelefonoApi(telefono) {
  const apiUrl = process.env.MEDICOS_API_URL || process.env.PROMOCIONES_API_URL;

  if (!apiUrl || !telefono) {
    return null;
  }

  const normalizedTelefono = String(telefono).replace(/\s+/g, '').trim();
//console.log(normalizedTelefono);
//console.log(`${apiUrl.replace(/\/$/, '')}/api/medicos/telefono/${encodeURIComponent(normalizedTelefono)}`);
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/medicos/telefono/${encodeURIComponent(normalizedTelefono)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    return data?.id || data?._id || null;
  } catch (error) {
    console.warn(`Fallo consultando API de médico por telefono: ${telefono}`, error?.message || error);
    return null;
  }
}

async function obtenerDoctorDataPorTelefonoApi(telefono) {
  const apiUrl = process.env.MEDICOS_API_URL || process.env.PROMOCIONES_API_URL;

  if (!apiUrl || !telefono) {
    return null;
  }

  const normalizedTelefono = String(telefono).replace(/\s+/g, '').trim();

  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/medicos/telefono/${encodeURIComponent(normalizedTelefono)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch (error) {
    console.warn(`Fallo consultando datos del médico por telefono: ${telefono}`, error?.message || error);
    return null;
  }
}

async function buscarPromocionesPorApi({ medicoId, medicamentos = [], telefonoMedico } = {}) {
  const apiUrl = process.env.PROMOCIONES_API_URL;

  if (!apiUrl || !medicoId) {
    return [];
  }

  const payload = await fetchJsonFromApi(apiUrl, {
    medicoId,
    telefonoMedico
  }, 10000, false);

  const list = normalizeApiList(payload);
  return list
    .map((item) => normalizePromotionFromApi(item, medicoId))
    .filter(Boolean);
}

async function loginDoctorPorPhone({ rut, phone, baseUrl }) {
  const apiUrl = process.env.MUESTRAS_MEDICAS_API_URL;

  if (!apiUrl || !rut || !phone) {
    return null;
  }

  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/v1/user/loginByPhone`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        rut: rut.replace(/\./g, '').replace(/-/g, '').trim(),
        phone: phone
      })
    });

    if (!response.ok) {
      return null;
    }

  console.log(JSON.stringify({
        rut: rut.replace(/\./g, '').replace(/-/g, '').trim(),
        phone: phone
      }));

    const data = await response.json();
    const user = data?.error?.message?.user || data?.error?.user || data?.message?.user || null;
    const doctor = user?.doctor || user?.doctorInfo || {};
    const token = user?.token || data?.token || null;
    const doctorId = doctor?._id || doctor?.id || null;

    console.log(user);

    if (!doctorId || !token) {
      return null;
    }

    console.log('Login doctor por phone response data:', data);

    return {
      doctorId,
      token,
      user,
      raw: data
    };
  } catch (error) {
    console.warn('Fallo en loginByPhone para muestras médicas:', error?.message || error);
    return null;
  }
}

async function buscarMuestrasMedicasPorApi({ medicoId, medicamentos = [], telefonoMedico, rut, phone } = {}) {
  const apiUrl = process.env.MUESTRAS_MEDICAS_API_URL;

  if (!apiUrl) {
    return [];
  }

  let doctorRut = rut;
  let doctorPhone = phone || telefonoMedico;

  if (!doctorRut || !doctorPhone) {
    const doctorData = await obtenerDoctorDataPorTelefonoApi(telefonoMedico);
    doctorRut = doctorData?.rut || doctorData?.RUT || doctorRut;
    doctorPhone = doctorData?.contacto?.telefono || doctorData?.phone || doctorPhone;
  }

  const loginResult = await loginDoctorPorPhone({
    rut: doctorRut,
    phone: doctorPhone,
    baseUrl: apiUrl
  });
 
 console.log('loginResult')
  console.log(loginResult);
  if (!loginResult?.doctorId || !loginResult?.token) {
    return [];
  }


  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/v1/doctor-kit?doctorId=${encodeURIComponent(String(loginResult.doctorId))}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginResult.token}`
      }
    });

    if (!response.ok) {
      return [];
    }

    const data = await response.json();
    const products = normalizeApiList(data);

    return products
      .map((item) => ({
        _id: item?._id || item?.id || null,
        nombre: item?.name || item?.nombre || item?.titulo || 'Muestra médica',
        descripcion: item?.descripcion || item?.description || `${item?.assigned ?? 0} asignadas, ${item?.used ?? 0} usadas`,
        cantidad: item?.assigned ?? item?.cantidad ?? item?.stock ?? null,
        disponible: !item?.isExpire && !item?.alreadyUsed && (item?.assigned ?? 0) > (item?.used ?? 0),
        ...item
      }))
      .filter(Boolean);
  } catch (error) {
    console.warn('Fallo consultando doctor-kit para muestras médicas:', error?.message || error);
    return [];
  }
}

module.exports = {
  buscarMedicoPorTelefonoApi,
  obtenerDoctorDataPorTelefonoApi,
  buscarPromocionesPorApi,
  buscarMuestrasMedicasPorApi,
  loginDoctorPorPhone
};
