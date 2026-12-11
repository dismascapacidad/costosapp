/**
 * precios-masivos.js
 * Edición masiva de precios de insumos y productos.
 * Funciones puras que previsualizan sin persistir — el llamador decide si aplica.
 *
 * Modos de ajuste:
 *   'porcentaje' — aplica N% sobre el valor actual  (puede ser negativo)
 *   'suma'       — suma/resta un monto fijo          (puede ser negativo)
 *
 * Para insumos:   modifica precioCompra (costoUnitario se recalcula)
 * Para productos: modifica margenConsumidor y/o precioDistribuidor
 */

// ── Cálculo base ──────────────────────────────────────────────────────────────

function calcularNuevoValor(valorActual, modo, valor) {
  const nuevo = modo === 'porcentaje'
    ? valorActual * (1 + valor / 100)
    : valorActual + valor;
  return Math.max(0, nuevo);
}

// ── Previsualización insumos ──────────────────────────────────────────────────

function previsualizarAjusteInsumos(insumos, modo, valor) {
  return insumos.map(ins => {
    const precioNuevo = calcularNuevoValor(ins.precioCompra, modo, valor);
    return {
      id:           ins.id,
      nombre:       ins.nombre,
      unidad:       ins.unidad,
      precioActual: ins.precioCompra,
      precioNuevo,
      delta:        precioNuevo - ins.precioCompra
    };
  });
}

// ── Previsualización productos ────────────────────────────────────────────────

/**
 * Previsualiza el ajuste sobre productos SIN persistir.
 * campo: 'margen' | 'distribuidor' | 'ambos'
 *
 * Para el margen consumidor: ajusta margenConsumidor y recalcula precioFinal.
 * Para distribuidor: si el producto tiene precioDistribuidor manual → ajusta ese precio;
 *   si usa margenDistribuidor → ajusta el margen.
 */
function previsualizarAjusteProductos(productos, modo, valor, campo, insumos) {
  return productos.map(p => {
    // ── Consumidor ──
    let margenActual  = p.margenConsumidor ?? p.margenDeseado ?? 45;
    let margenNuevo   = margenActual;
    let precioConsumidorActual = 0;
    let precioConsumidorNuevo  = 0;

    try { precioConsumidorActual = calcularPrecioSugerido(p, insumos); } catch (_) {}

    if (campo === 'margen' || campo === 'ambos') {
      margenNuevo = Math.min(99, Math.max(0, calcularNuevoValor(margenActual, modo, valor)));
      try {
        const pTemp = {
          ...p,
          modoConsumidor:   'margen',
          margenConsumidor: margenNuevo
        };
        precioConsumidorNuevo = calcularPrecioSugerido(pTemp, insumos);
      } catch (_) {}
    } else {
      precioConsumidorNuevo = precioConsumidorActual;
    }

    // ── Distribuidor ──
    let precioDistribActual = p.precioDistribuidor || 0;
    let precioDistribNuevo  = precioDistribActual;

    if (campo === 'distribuidor' || campo === 'ambos') {
      if (p.modoDistribuidor === 'precio' && precioDistribActual > 0) {
        // Tiene precio manual → ajustar precio
        precioDistribNuevo = calcularNuevoValor(precioDistribActual, modo, valor);
      } else {
        // Usa margen → ajustar margenDistribuidor y recalcular precio
        const mdActual = p.margenDistribuidor ?? 20;
        const mdNuevo  = Math.min(99, Math.max(0, calcularNuevoValor(mdActual, modo, valor)));
        const pFinal   = campo === 'ambos' ? precioConsumidorNuevo : precioConsumidorActual;
        precioDistribActual = pFinal > 0 ? pFinal * (1 - mdActual / 100) : 0;
        precioDistribNuevo  = pFinal > 0 ? pFinal * (1 - mdNuevo  / 100) : 0;
      }
    }

    return {
      id:   p.id,
      nombre: p.nombre,
      sku:  p.sku || '—',
      margenActual,
      margenNuevo,
      precioConsumidorActual,
      precioConsumidorNuevo,
      precioDistribActual,
      precioDistribNuevo
    };
  });
}

// ── Margen objetivo por categoría ─────────────────────────────────────────────

/**
 * Margen (sobre precio) mínimo equivalente a un markup (sobre costo) mínimo.
 * markup 50% → margen 33,33%.
 */
function margenMinimoParaMarkup(markupMin) {
  return (markupMin / (100 + markupMin)) * 100;
}

/** Margen efectivo: el objetivo, subido si hace falta para respetar el markup mínimo. */
function margenEfectivoConPiso(margenObjetivo, markupMin) {
  return Math.min(99, Math.max(margenObjetivo, margenMinimoParaMarkup(markupMin)));
}

function categoriaDeProducto(p) {
  return (p.categoria || '').trim() || 'Sin categoría';
}

/**
 * Previsualiza fijar el margen consumidor de los productos de las categorías
 * indicadas. No persiste. Los productos sin costo se devuelven con omitido=true.
 */
function previsualizarMargenPorCategoria(productos, insumos, categorias, margenObjetivo, markupMin) {
  const margenFinal = margenEfectivoConPiso(margenObjetivo, markupMin);
  return productos
    .filter(p => categorias.indexOf(categoriaDeProducto(p)) >= 0)
    .map(p => {
      const costo = calcularCostoTotal(p, insumos, productos);
      let precioActual = 0;
      try { precioActual = calcularResumen(p, insumos, productos).precioFinal; } catch (_) {}
      const base = {
        id: p.id, nombre: p.nombre, sku: p.sku || '—', categoria: categoriaDeProducto(p),
        costo, precioActual, margenActual: p.margenConsumidor ?? p.margenDeseado ?? 45
      };
      if (!(costo > 0)) return { ...base, omitido: true, precioNuevo: precioActual, margenNuevo: base.margenActual, markupNuevo: 0 };
      const precioNuevo = precioDesdeMargen(costo, margenFinal);
      return { ...base, omitido: false, precioNuevo, margenNuevo: margenFinal,
               markupNuevo: calcularMarkupImplicito(costo, precioNuevo) };
    });
}

/**
 * Aplica el margen a los productos indicados (ids). Reemplaza también el piso
 * (precioFinal) — si no, un precio viejo más alto seguiría pisando al nuevo.
 * Aborta antes de guardar si algún markup resultara menor al mínimo.
 */
function aplicarMargenPorCategoria(ids, margenObjetivo, markupMin) {
  const AD = window.AppData;
  const margenFinal = margenEfectivoConPiso(margenObjetivo, markupMin);
  const cambios = [];
  ids.forEach(id => {
    const p = AD.productos.find(x => x.id === id);
    if (!p) return;
    const costo = calcularCostoTotal(p, AD.insumos, AD.productos);
    if (!(costo > 0)) return;
    const precio = precioDesdeMargen(costo, margenFinal);
    const markup = calcularMarkupImplicito(costo, precio);
    if (markup < markupMin - 1e-9) throw new Error('Markup menor al mínimo en "' + p.nombre + '". No se guardó nada.');
    cambios.push({ p, precio, markup });
  });
  const ahora = new Date().toISOString();
  cambios.forEach(({ p, precio, markup }) => {
    p.modoConsumidor     = 'margen';
    p.margenConsumidor   = margenFinal;
    p.margenDeseado      = margenFinal; // retrocompat
    p.precioFinal        = precio;
    p.markup             = markup;
    p.precioDistribuidor = precio * (1 - (p.margenDistribuidor ?? 20) / 100);
    p.fechaActualizacion = ahora;
  });
  saveData(AD);
  return cambios.length;
}

// ── Aplicación a insumos (modifica AppData y persiste) ────────────────────────

function aplicarAjusteInsumos(ids, modo, valor) {
  ids.forEach(id => {
    const ins = window.AppData.insumos.find(i => i.id === id);
    if (!ins) return;
    ins.precioCompra = calcularNuevoValor(ins.precioCompra, modo, valor);
    ins.costoUnitario = calcularCostoUnitario(
      ins.precioCompra, ins.cantidadCompra, ins.moneda, window.AppData.tipoCambioManual
    );
    ins.fechaActualizacion = new Date().toISOString();
  });
  saveData(window.AppData);
}

// ── Aplicación a productos (modifica AppData y persiste) ─────────────────────

function aplicarAjusteProductos(ids, modo, valor, campo) {
  ids.forEach(id => {
    const p = window.AppData.productos.find(x => x.id === id);
    if (!p) return;

    if (campo === 'margen' || campo === 'ambos') {
      const mc = p.margenConsumidor ?? p.margenDeseado ?? 45;
      p.margenConsumidor = Math.min(99, Math.max(0, calcularNuevoValor(mc, modo, valor)));
      p.modoConsumidor   = 'margen';
      p.margenDeseado    = p.margenConsumidor; // retrocompat
    }

    if (campo === 'distribuidor' || campo === 'ambos') {
      if (p.modoDistribuidor === 'precio' && p.precioDistribuidor > 0) {
        p.precioDistribuidor = calcularNuevoValor(p.precioDistribuidor, modo, valor);
      } else {
        const md = p.margenDistribuidor ?? 20;
        p.margenDistribuidor = Math.min(99, Math.max(0, calcularNuevoValor(md, modo, valor)));
        p.modoDistribuidor   = 'margen';
      }
    }

    p.fechaActualizacion = new Date().toISOString();
  });
  saveData(window.AppData);
}
