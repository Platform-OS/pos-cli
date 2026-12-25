import{n,r}from"./BNu7D3bT.js";var e=[`SCHEDULED`,`DEAD`,`RUNNING`],t={get:async(n,t)=>{let i=parseInt(n?.page)>0?parseInt(n.page):1,a=``;n?.id&&(a=`id: { value: ${JSON.stringify(String(n.id))} }`);let o=``;e.includes(n?.type)&&(o=`type: ${n.type}`);let s=`
      query {
        admin_background_jobs(
          per_page: 20,
          page: ${i}
          filter: {
            ${a}
            ${o}
          }
        ) {
          has_next_page,
          has_previous_page,
          total_pages,
          results {
            id
            arguments
            attempts
            created_at
            dead_at
            error
            error_class
            error_message
            failed_at
            form_configuration_name
            form_name
            id
            label
            liquid_body
            partial_name
            locked_at
            queue
            resource_id
            resource_type
            retry_at
            run_at
            source_name
            source_type
            started_at
            updated_at
          }
        }
      }`;return r({query:s},t).then(n=>n.admin_background_jobs)},delete:async r=>{let e=Object.fromEntries(r.properties.entries()).id,t=`
      mutation {
        admin_background_job_delete(id: ${JSON.stringify(String(e))}) {
          id
        }
      }
    `;return n({query:t},!1)},retry:async r=>{let e=Object.fromEntries(r.properties.entries()).id,t=`
      mutation {
        admin_background_job_retry(id: ${JSON.stringify(String(e))}){
          id
        }
      }
    `;return n({query:t},!1)},stop:async r=>{let e=Object.fromEntries(r.properties.entries()).id,t=`
      mutation {
        admin_background_job_stop(id: ${JSON.stringify(String(e))}){
          id
        }
      }
    `;return n({query:t},!1)}};export{t};