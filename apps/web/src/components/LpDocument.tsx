import type { Letterhead, PoliceReportData } from "../lib/lp";
import {
  formatBirthDate,
  formatIncidentTime,
  formatReportedTime,
  formatSignDate,
  personLine,
  summaryLine
} from "../lib/lp";

interface LpDocumentProps {
  report: PoliceReportData;
  letterhead: Letterhead;
}

/**
 * Dokumen Laporan Polisi siap cetak (A4). Tata letak mengikuti format LP
 * Model A/B: kop, nomor, identitas pelapor, peristiwa, tabel 2×2 (tindak
 * pidana · saksi · barang bukti · uraian), tanda tangan pelapor, tindakan,
 * dan penandatangan. Warna selalu hitam-putih, tidak ikut tema dashboard.
 */
export function LpDocument({ report, letterhead }: LpDocumentProps) {
  const p = report.pelapor;
  const e = report.peristiwa;
  const sign = report.penandatangan;
  const reference = e.waktuKejadian || e.waktuDilaporkan;
  const summary = summaryLine(report);
  const place = [
    e.tempatKejadian,
    e.lat !== null && e.lng !== null && !e.tempatKejadian.includes("KOORDINAT")
      ? `TITIK KOORDINAT ${e.lat}, ${e.lng}`
      : null
  ]
    .filter(Boolean)
    .join(", ");
  const kontak = `nomor HP. ${p.hp || "-"} / telp. ${p.telp || "-"} / email: ${p.email || "-"} / akun media sosial: ${
    p.medsos || "-"
  }`;
  const kapolsekLines = (sign.kapolsekJabatan ?? "").split("\n").filter(Boolean);
  const showKapolsek = kapolsekLines.length > 0 || Boolean(sign.kapolsekNama);
  const lahir = [p.tempatLahir, formatBirthDate(p.tanggalLahir)].filter(Boolean).join(" , ");

  return (
    <article className="lp-doc">
      <header className="lp-head">
        <div className="lp-kop">
          {letterhead.lines.filter(Boolean).map((line, index) => (
            <div key={index}>{line}</div>
          ))}
        </div>
        <div className="lp-model">Model {report.model}</div>
      </header>
      <div className="lp-justitia">&quot; PRO JUSTITIA &quot;</div>
      {letterhead.logoDataUrl ? (
        <img className="lp-logo" src={letterhead.logoDataUrl} alt="" />
      ) : (
        <div className="lp-logo-space" />
      )}
      <div className="lp-title">LAPORAN POLISI</div>
      <div className="lp-number">Nomor : {report.reportNo}</div>

      <section className="lp-section">
        <h4>YANG MELAPORKAN</h4>
        <ol className="lp-fields">
          <Field label="Nama" value={p.nama} />
          <Field label="Nomor Identitas" value={p.nik} />
          <Field label="Kewarganegaraan" value={p.kewarganegaraan} />
          <Field label="Jenis Kelamin" value={p.jenisKelamin} />
          <Field label="Tempat/tanggal lahir" value={lahir} />
          <Field label="Pekerjaan" value={p.pekerjaan} />
          <Field label="Agama" value={p.agama} />
          <Field label="Alamat" value={p.alamat} />
          <Field label="Kontak" value={kontak} />
        </ol>
      </section>

      <section className="lp-section">
        <h4>PERISTIWA YANG TERJADI</h4>
        <ol className="lp-fields">
          <Field label="Waktu Kejadian" value={formatIncidentTime(e.waktuKejadian)} />
          <Field label="Tempat Kejadian" value={place} />
          <Field label="Apa Yang Terjadi" value={e.apaYangTerjadi} />
          <Field label="Siapa terlapor" value={e.terlapor} />
          <Field
            label="Siapa korban"
            value={
              report.korban.length
                ? report.korban.map((person) => personLine(person, reference)).join("; ")
                : "-"
            }
          />
          <Field label="Kapan dilaporkan" value={formatReportedTime(e.waktuDilaporkan)} />
        </ol>
      </section>

      <table className="lp-grid">
        <tbody>
          <tr>
            <th>TINDAK PIDANA APA:</th>
            <th>NAMA DAN ALAMAT SAKSI-SAKSI:</th>
          </tr>
          <tr>
            <td>{report.tindakPidana || "-"}</td>
            <td>
              {report.saksi.length ? (
                <ol className="lp-list">
                  {report.saksi.map((person, index) => (
                    <li key={index}>{personLine(person, reference)}</li>
                  ))}
                </ol>
              ) : (
                "-"
              )}
            </td>
          </tr>
          <tr>
            <th>BARANG BUKTI:</th>
            <th>URAIAN SINGKAT YANG DILAPORKAN:</th>
          </tr>
          <tr>
            <td>
              {report.barangBukti.length ? (
                <ol className="lp-list">
                  {report.barangBukti.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ol>
              ) : (
                "-"
              )}
            </td>
            <td className="lp-uraian">
              <p>{report.uraian || "-"}</p>
              {summary ? <p>{summary}</p> : null}
            </td>
          </tr>
        </tbody>
      </table>

      <p className="lp-statement">
        Pelapor atau Pengadu memberikan keterangannya, kemudian membubuhkan tandatangannya di bawah ini.
      </p>
      <div className="lp-reporter-sign">
        <b>Pelapor</b>
        <span>( {p.nama || "................................"} )</span>
      </div>

      <section className="lp-actions">
        <h5>TINDAKAN YANG DILAKUKAN</h5>
        <ol>
          {report.tindakan.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      </section>

      <footer className="lp-signers">
        <div className="lp-signer">
          {/* Bila ada blok Kapolsek, kata MENGETAHUI dipakai di blok Kapolsek saja. */}
          {showKapolsek ? null : <b>MENGETAHUI</b>}
          {sign.mengetahuiJabatan
            .split("\n")
            .filter(Boolean)
            .map((line, index) => (
              <span key={index}>{line}</span>
            ))}
          <div className="lp-sign-space" />
          <span className="lp-sign-name">{sign.mengetahuiNama || " "}</span>
          <span className="lp-sign-rank">{sign.mengetahuiPangkat || " "}</span>
        </div>
        <div className="lp-signer">
          <span>
            {[sign.kota, formatSignDate(sign.tanggal)].filter(Boolean).join(" , ")}
          </span>
          <span>Yang menerima laporan,</span>
          <div className="lp-sign-space" />
          <span className="lp-sign-name">{sign.penerimaNama || " "}</span>
          <span className="lp-sign-rank">{sign.penerimaPangkat || " "}</span>
        </div>
      </footer>
      {showKapolsek ? (
        <div className="lp-signer lp-signer-kapolsek">
          <b>MENGETAHUI</b>
          {kapolsekLines.map((line, index) => (
            <b key={index}>{line}</b>
          ))}
          <div className="lp-sign-space" />
          <span className="lp-sign-name">{sign.kapolsekNama || " "}</span>
          <span className="lp-sign-rank">{sign.kapolsekPangkat || " "}</span>
        </div>
      ) : null}
    </article>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <li>
      <span className="lp-label">{label}</span>
      <span className="lp-colon">:</span>
      <span className="lp-value">{value || "-"}</span>
    </li>
  );
}
